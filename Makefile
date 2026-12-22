# PhasentRX Web SDR. Run `make` for a list of targets.

# Prefer rustup's cargo: distribution packages usually lack the wasm32 target.
ifneq ($(wildcard $(HOME)/.cargo/bin/cargo),)
export PATH := $(HOME)/.cargo/bin:$(PATH)
endif

DEPS := web/node_modules/.package-lock.json

.DEFAULT_GOAL := help
.PHONY: help install dev build preview wasm test test-dsp test-web test-browser typecheck clean distclean

help: ## List the targets
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  %-14s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

$(DEPS): web/package.json web/package-lock.json
	cd web && npm ci
	@touch $@

install: $(DEPS) ## Install the web dependencies

dev: $(DEPS) ## Build the DSP module and start the development server
	cd web && npm run dev

build: $(DEPS) ## Build the site for release into web/dist
	cd web && npm run build

preview: build ## Build, then serve web/dist locally
	cd web && npm run preview

wasm: ## Rebuild only the DSP module (a running dev server picks it up)
	./scripts/build-wasm.sh

test: test-dsp test-web ## Run the fast tests: DSP and app logic

test-dsp: ## Run the native DSP tests
	cargo test -p phasent-dsp

test-web: $(DEPS) ## Run the app logic tests
	cd web && npm test

test-browser: build ## Run the browser tests (CHROME=/path uses an installed browser)
	cd web && npm run test:browser

typecheck: wasm $(DEPS) ## Check the TypeScript types
	cd web && npm run typecheck

clean: ## Remove build output
	rm -rf target web/dist web/src/wasm/dsp.wasm web/public/LICENSE.txt web/public/THIRD-PARTY-NOTICES.txt web/test-results web/playwright-report

distclean: clean ## Also remove the installed web dependencies
	rm -rf web/node_modules
