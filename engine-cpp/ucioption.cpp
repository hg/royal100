#include <algorithm>
#include <atomic>
#include <cassert>
#include <cctype>
#include <charconv>
#include <cstdlib>
#include <optional>
#include <ostream>
#include <string_view>

#include "misc.h"
#include "search.h"
#include "thread.h"
#include "uci.h"

using std::string;

UCI::OptionsMap Options; // Global object

namespace UCI {

namespace {

  /// Whole-token integer parsing for spin option values.
  std::optional<int> parse_int(std::string_view s) {

    int value;
    const char* first = s.data();
    const char* last = first + s.size();
    const auto [end, ec] = std::from_chars(first, last, value);
    if (ec != std::errc{} || end != last)
        return std::nullopt;
    return value;
  }

  bool equal_ci(std::string_view a, std::string_view b) {

    return a.size() == b.size()
        && std::equal(a.begin(), a.end(), b.begin(),
                      [](char c1, char c2) {
                          return std::tolower(static_cast<unsigned char>(c1))
                               == std::tolower(static_cast<unsigned char>(c2));
                      });
  }

  /// Combo values are whitespace separated tokens in the default specification.
  bool valid_combo_value(std::string_view defaults, std::string_view value) {

    size_t pos = 0;
    while (pos < defaults.size())
    {
        while (pos < defaults.size()
               && std::isspace(static_cast<unsigned char>(defaults[pos])))
            ++pos;

        const size_t start = pos;
        while (pos < defaults.size()
               && !std::isspace(static_cast<unsigned char>(defaults[pos])))
            ++pos;

        const std::string_view token = defaults.substr(start, pos - start);
        if (!token.empty() && !equal_ci(token, "var") && equal_ci(token, value))
            return true;
    }
    return false;
  }

  const char* type_name(Option::Type type) {

    switch (type)
    {
    case Option::Type::Button: return "button";
    case Option::Type::Check:  return "check";
    case Option::Type::Spin:   return "spin";
    case Option::Type::String: return "string";
    case Option::Type::Combo:  return "combo";
    }
    std::abort();
  }

} // namespace


/// 'On change' actions, triggered by an option's value change
void on_clear_hash(const Option&) { Search::clear(); }
void on_threads(const Option& o) { Threads.set(size_t(o.as_int())); }


/// Our case insensitive less() function as required by UCI protocol
bool CaseInsensitiveLess::operator() (const string& s1, const string& s2) const {

  return std::lexicographical_compare(s1.begin(), s1.end(), s2.begin(), s2.end(),
         [](char c1, char c2) {
             return std::tolower(static_cast<unsigned char>(c1))
                  < std::tolower(static_cast<unsigned char>(c2));
         });
}


/// UCI::init() initializes the UCI options to their hard-coded default values

void init(OptionsMap& o) {

  o["Contempt"]              << Option(24, -100, 100);
  o["Analysis Contempt"]     << Option("Both var Off var White var Black var Both", "Both");
  o["Threads"]               << Option(1, 1, 512, on_threads);
  o["Clear Hash"]            << Option(on_clear_hash);
  o["Ponder"]                << Option(false);
  o["MultiPV"]               << Option(1, 1, 500);
  o["Skill Level"]           << Option(20, 0, 20);
  o["Move Overhead"]         << Option(10, 0, 5000);
  o["Slow Mover"]            << Option(100, 10, 1000);
  o["nodestime"]             << Option(0, 0, 10000);
  o["UCI_Chess960"]          << Option(false);
  o["UCI_AnalyseMode"]       << Option(false);
  o["UCI_LimitStrength"]     << Option(false);
  o["UCI_Elo"]               << Option(1350, 1350, 2850);
}


/// operator<<() is used to print all the options default values in chronological
/// insertion order (the idx field) and in the format defined by the UCI protocol.

std::ostream& operator<<(std::ostream& os, const OptionsMap& om) {

  for (size_t idx = 0; idx < om.size(); ++idx)
      for (const auto& it : om)
          if (it.second.idx == idx)
          {
              const Option& o = it.second;
              os << "\noption name " << it.first << " type " << type_name(o.type);

              switch (o.type)
              {
              case Option::Type::Button:
                  break;

              case Option::Type::Check:
                  os << " default "
                     << (std::get<Option::CheckData>(o.data).defaultValue ? "true" : "false");
                  break;

              case Option::Type::Spin:
              {
                  const auto& spin = std::get<Option::SpinData>(o.data);
                  os << " default " << spin.defaultValue
                     << " min "     << spin.min
                     << " max "     << spin.max;
                  break;
              }

              case Option::Type::String:
              case Option::Type::Combo:
                  os << " default " << std::get<Option::TextData>(o.data).defaultValue;
                  break;
              }

              break;
          }

  return os;
}


/// Option class constructors and conversion operators

Option::Option(OnChange f)
  : type(Type::Button), on_change(f) {}

Option::Option(bool v, OnChange f)
  : type(Type::Check), data(CheckData{v, v}), on_change(f) {}

Option::Option(const char* v, OnChange f)
  : type(Type::String), data(TextData{v, v}), on_change(f) {}

Option::Option(int v, int minv, int maxv, OnChange f)
  : type(Type::Spin), data(SpinData{v, v, minv, maxv}), on_change(f) {}

Option::Option(const char* v, const char* cur, OnChange f)
  : type(Type::Combo), data(TextData{v, cur}), on_change(f) {}

bool Option::as_bool() const {
  assert(type == Type::Check);
  const auto* check = std::get_if<CheckData>(&data);
  if (type != Type::Check || !check)
      std::abort();
  return std::atomic_ref(check->currentValue).load(std::memory_order_relaxed);
}

int Option::as_int() const {
  assert(type == Type::Spin);
  const auto* spin = std::get_if<SpinData>(&data);
  if (type != Type::Spin || !spin)
      std::abort();
  return std::atomic_ref(spin->currentValue).load(std::memory_order_relaxed);
}

std::string Option::as_string() const {
  assert(type == Type::String);
  const auto* text = std::get_if<TextData>(&data);
  if (type != Type::String || !text)
      std::abort();
  return text->currentValue;
}

bool Option::operator==(const char* s) const {
  assert(type == Type::Combo);
  const auto* combo = std::get_if<TextData>(&data);
  if (type != Type::Combo || !combo)
      std::abort();
  return equal_ci(combo->currentValue, s);
}


/// operator<<() inits options and assigns idx in the correct printing order

void Option::operator<<(const Option& o) {

  static size_t insert_order = 0;

  *this = o;
  idx = insert_order++;
}


/// operator=() updates currentValue and triggers on_change() action. It's up to
/// the GUI to check for option's limits, but we could receive the new value
/// from the user by console window, so let's check the bounds anyway.

Option& Option::operator=(const string& v) {

  if (type != Type::Button && v.empty())
      return *this;

  switch (type)
  {
  case Type::Button:
      break;

  case Type::Check:
  {
      auto& check = std::get<CheckData>(data);
      if (v == "true")
          std::atomic_ref(check.currentValue).store(true, std::memory_order_relaxed);
      else if (v == "false")
          std::atomic_ref(check.currentValue).store(false, std::memory_order_relaxed);
      else
          return *this;
      break;
  }

  case Type::Spin:
  {
      auto& spin = std::get<SpinData>(data);
      const auto parsed = parse_int(v);
      if (!parsed || *parsed < spin.min || *parsed > spin.max)
          return *this;
      std::atomic_ref(spin.currentValue).store(*parsed, std::memory_order_relaxed);
      break;
  }

  case Type::String:
      std::get<TextData>(data).currentValue = v;
      break;

  case Type::Combo:
  {
      auto& combo = std::get<TextData>(data);
      if (!valid_combo_value(combo.defaultValue, v))
          return *this;
      combo.currentValue = v;
      break;
  }
  }

  if (on_change)
      on_change(*this);

  return *this;
}

} // namespace UCI
