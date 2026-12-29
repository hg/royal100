.PHONY: run
run: out/cpp.js out/cpp.wasm out/rust.wasm
	node run.mjs

out/cpp.js out/cpp.wasm &: bench.cpp Makefile
	mkdir -p out
	em++ $< -o out/cpp.js -O3 -flto -std=c++20 -pthread -sMODULARIZE -sEXPORT_NAME=makeCpp \
		-sENVIRONMENT=web,worker -sPTHREAD_POOL_SIZE='Module.poolSize' \
		-sINCOMING_MODULE_JS_API=mainScriptUrlOrBlob \
		-sINITIAL_MEMORY=67108864 -sDEFAULT_PTHREAD_STACK_SIZE=2097152

out/rust.wasm: bench.rs Makefile
	mkdir -p out
	rustc $< -o $@ --edition=2024 --target wasm32-wasip1-threads --crate-type=cdylib \
		-O -C lto=fat -C link-arg=--max-memory=67108864
