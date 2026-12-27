# Stockfish, a UCI chess playing engine derived from Glaurung 2.1
# Copyright (C) 2004-2008 Tord Romstad (Glaurung author)
# Copyright (C) 2008-2015 Marco Costalba, Joona Kiiski, Tord Romstad
# Copyright (C) 2015-2019 Marco Costalba, Joona Kiiski, Gary Linscott, Tord Romstad
#
# Stockfish is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# Stockfish is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with this program.  If not, see <http://www.gnu.org/licenses/>.

# Two builds are supported:
#
#   make -j worker              native gcc worker tuned for this machine
#   make -j ARCH=wasm build     Emscripten WebAssembly build (default)

.DEFAULT_GOAL := build

SRCS = benchmark.cpp bitboard.cpp evaluate.cpp main.cpp rules.cpp codec.cpp json11.cpp \
	misc.cpp movegen.cpp movepick.cpp pawns.cpp position.cpp psqt.cpp queenmate.cpp \
	search.cpp thread.cpp timeman.cpp uci.cpp ucioption.cpp

# WebAssembly build

ARCH ?= wasm
ifneq ($(ARCH),wasm)
$(error Unsupported ARCH=$(ARCH); use 'make ARCH=wasm build' or 'make worker')
endif

EMXX ?= em++
EMFLAGS = -s MODULARIZE=1 -s EXPORT_NAME="Royal100" -s ENVIRONMENT=web,worker -s PTHREAD_POOL_SIZE=1
# Recursive search keeps move lists on the stack; Emscripten defaults to 64 KiB.
EMFLAGS += -s DEFAULT_PTHREAD_STACK_SIZE=2097152
EMFLAGS += -s EXIT_RUNTIME=0 -s EXPORTED_RUNTIME_METHODS=ccall --pre-js pre.js
EMFLAGS += -s INCOMING_MODULE_JS_API=print,postRun,locateFile,mainScriptUrlOrBlob
EMFLAGS += -s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=71303168 -s MAXIMUM_MEMORY=2147483648
EMFLAGS += -s FILESYSTEM=0 --closure 1
EMFLAGS += -s STRICT=1 -s ASSERTIONS=0

WASM_CXXFLAGS = -pthread -Wall -Wcast-qual -fno-exceptions -std=c++17 -DNDEBUG -O3 \
	-DIS_64BIT -DNO_PREFETCH -DUSE_POPCNT -DROYAL_WASM -flto
WASM_LDFLAGS = $(WASM_CXXFLAGS) $(EMFLAGS) -lpthread

WASM_DIR = .wasm
WASM_OBJS = $(addprefix $(WASM_DIR)/,$(SRCS:.cpp=.o))
WASM_JS = royal100.js

$(WASM_DIR)/%.o: %.cpp Makefile
	@mkdir -p $(@D)
	$(EMXX) $(WASM_CXXFLAGS) -MMD -MP -c $< -o $@

$(WASM_JS): $(WASM_OBJS) pre.js
	$(EMXX) -o $@ $(WASM_OBJS) $(WASM_LDFLAGS)

-include $(WASM_OBJS:.o=.d)

# Native worker

BUILD_ID ?= local
NATIVE_FLAGS = -pthread -std=c++17 -DIS_64BIT -DNO_PREFETCH -DBUILD_ID='"$(BUILD_ID)"'
ifeq ($(origin NATIVE_CPU_FLAGS),undefined)
# On x86-64, GCC generates faster bitboard code without AVX-512.
NATIVE_CPU_FLAGS := -march=native -mtune=native \
	$(if $(filter x86_64%,$(shell g++ -dumpmachine 2>/dev/null)),-mno-avx512f)
endif
NATIVE_OPT ?= -O3 -DNDEBUG
NATIVE_EXE ?= royal100

# Keep deployment and local objects separate even when they share a build ID.
NATIVE_CONFIG := $(firstword $(shell printf '%s\n' '$(NATIVE_CPU_FLAGS)' '$(NATIVE_OPT)' | cksum))
NATIVE_DIR = .native/$(BUILD_ID)/$(NATIVE_CONFIG)
NATIVE_OBJS = $(addprefix $(NATIVE_DIR)/,$(SRCS:.cpp=.o))

$(NATIVE_DIR)/%.o: %.cpp Makefile
	@mkdir -p $(@D)
	g++ $(NATIVE_FLAGS) $(NATIVE_OPT) $(NATIVE_CPU_FLAGS) -MMD -MP -c $< -o $@

-include $(NATIVE_OBJS:.o=.d)

worker: $(NATIVE_OBJS)
	g++ -pthread $(NATIVE_OPT) $(NATIVE_CPU_FLAGS) $^ -o "$(NATIVE_EXE)"

rules-test: worker
	node ../chess-ui/browser/rules.mjs

rules-asan:
	$(MAKE) worker BUILD_ID=asan NATIVE_OPT="-O1 -g -fsanitize=address -fno-omit-frame-pointer"
	node ../chess-ui/browser/rules.mjs
	node ../chess-ui/browser/search.mjs
	g++ $(NATIVE_FLAGS) $(NATIVE_CPU_FLAGS) -fsanitize=address tests/pv.cpp -o .native/pv
	.native/pv

search-tsan:
	$(MAKE) worker BUILD_ID=tsan NATIVE_OPT="-O1 -g -fsanitize=thread -fno-omit-frame-pointer"
	TSAN_OPTIONS=halt_on_error=1 node ../chess-ui/browser/search.mjs

# Public targets

.PHONY: build all worker rules-test rules-asan search-tsan clean help

build: $(WASM_JS)
all: $(WASM_JS)

clean:
	@rm -rf $(WASM_DIR) .native
	@rm -f $(WASM_JS) royal100.wasm royal100.worker.js *.o .depend *~ core

help:
	@echo ""
	@echo "Supported targets:"
	@echo ""
	@echo "build / all             > WebAssembly build (ARCH=wasm, default)"
	@echo "worker                  > Native engine tuned for the build machine (NATIVE_CPU_FLAGS to override)"
	@echo "rules-test              > Build worker and run browser/rules.mjs"
	@echo "rules-asan              > Build ASan worker and run rules, search and PV tests"
	@echo "search-tsan             > Build TSan worker and run browser/search.mjs"
	@echo "clean                   > Remove build outputs"
	@echo ""
	@echo "Examples:"
	@echo ""
	@echo "make -j worker"
	@echo "make -j ARCH=wasm build"
	@echo ""
