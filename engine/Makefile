.DEFAULT_GOAL := build
BUILD_ID ?= local
export BUILD_ID
NATIVE_EXE ?= royal100
RULES_EXE ?= rules
TRIPLE := x86_64-unknown-linux-gnu
STATIC := $(if $(filter 1,$(ROYAL100_STATIC)),-C target-feature=+crt-static)
WASM := royal100.js royal100.worker.js royal100.wasm

.PHONY: worker rules wasm install-wasm build all clean

worker:
	RUSTFLAGS="-C target-cpu=native $(STATIC)" \
		cargo build --locked --release --target $(TRIPLE) --target-dir target/worker --bin royal100
	install -m755 target/worker/$(TRIPLE)/release/royal100 "$(NATIVE_EXE)"

rules:
	RUSTFLAGS="-C target-cpu=x86-64 -C target-feature=+avx2 $(STATIC)" \
		cargo build --locked --release --target $(TRIPLE) --target-dir target/rules --bin royal100
	install -m755 target/rules/$(TRIPLE)/release/royal100 "$(RULES_EXE)"

all build: wasm

royal100.js royal100.worker.js: %: js/%
	cp $< $@

wasm: royal100.js royal100.worker.js
	RUSTFLAGS="-C link-arg=--max-memory=2147483648" cargo build --locked --profile wasm --target wasm32-wasip1-threads --lib
	cp target/wasm32-wasip1-threads/wasm/royal100.wasm royal100.wasm

install-wasm: wasm
	install -m644 $(WASM) ../chess-ui/public/engine/

clean:
	cargo clean
	rm -f royal100 rules $(WASM)
