.DEFAULT_GOAL := build
ARCH ?= wasm
BUILD_ID ?= local
export BUILD_ID
NATIVE_EXE ?= royal100
RULES_EXE ?= $(if $(filter command% environment,$(origin NATIVE_EXE)),$(NATIVE_EXE),rules)
TRIPLE := x86_64-unknown-linux-gnu
STATIC := $(if $(filter 1,$(ROYAL100_STATIC)),-C target-feature=+crt-static)
WASM := royal100.js royal100.worker.js royal100.wasm royal100.threaded.wasm

.PHONY: worker rules wasm-single wasm-threaded install-wasm build all clean
worker rules:
	RUSTFLAGS="-C $(if $(filter worker,$@),target-cpu=native,target-cpu=x86-64 -C target-feature=+avx2) $(STATIC)" cargo build --locked --release --target $(TRIPLE) --target-dir target/$@ --bin royal100
	install -m755 target/$@/$(TRIPLE)/release/royal100 "$(if $(filter worker,$@),$(NATIVE_EXE),$(RULES_EXE))"

all build: wasm-single wasm-threaded

royal100%.js: js/royal100%.js
	cp $< $@
royal100.js: js/royal100.js
	cp $< $@
wasm-single: royal100.js royal100.worker.js
	cargo build --locked --profile wasm --target wasm32-unknown-unknown --lib
	cp target/wasm32-unknown-unknown/wasm/royal100.wasm royal100.wasm
wasm-threaded: royal100.js royal100.worker.js
	RUSTFLAGS="-C link-arg=--max-memory=2147483648" cargo build --locked --profile wasm --target wasm32-wasip1-threads --lib
	cp target/wasm32-wasip1-threads/wasm/royal100.wasm royal100.threaded.wasm
install-wasm: build
	rm -f $(addprefix ../chess-ui/public/engine/,$(WASM))
	install -m644 $(WASM) ../chess-ui/public/engine/
clean:
	cargo clean
	rm -f royal100 rules $(WASM)
