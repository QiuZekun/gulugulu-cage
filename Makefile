SHELL := /bin/bash

APP_NAME := GuluguluSpikeApp
APP_BUNDLE := .build/GuluguluSpike.app
APP_BIN := $(APP_BUNDLE)/Contents/MacOS/$(APP_NAME)

ENGINE_HOST_NAME := gulugulu-engine-host
ENGINE_HOST_BIN := .build/release/$(ENGINE_HOST_NAME)

GUEST_DIR := .build/guest
GUEST_ARTIFACTS := $(GUEST_DIR)/vmlinuz $(GUEST_DIR)/initrd.img $(GUEST_DIR)/rootfs.ext4
GUEST_SOURCES := \
	guest-image/spike/Dockerfile \
	guest-image/spike/build-spike-image.sh \
	guest-image/spike/src/cage-wl-secctx.c \
	guest-image/spike/overlay/sbin/spike-init \
	guest-image/spike/overlay/usr/local/bin/spike-agent \
	guest-image/spike/overlay/etc/sway/config \
	guest-image/spike/overlay/etc/chromium/policies/managed/spike_lock.json

ENGINE_DIR := .build/engine
MIHOMO_DIR := .build/mihomo
MIHOMO_BIN := $(MIHOMO_DIR)/mihomo
DESKTOP_DIR := desktop
ELECTRON_BIN := $(DESKTOP_DIR)/node_modules/.bin/electron

.PHONY: all build-guest ensure-guest build-engine ensure-engine check-engine-cache ensure-mihomo build-app build-engine-host build-desktop build-icon package-dmg sign run run-spike run-desktop verify-0.1 verify-0.2 verify-0.3 verify-1.1 verify-1.2 verify-1.3 verify-1.4 verify-1.5 verify-2.1 verify-2.2 verify-2.3 verify-2.4 verify-2.5 verify-3.1 verify-3.2 verify-3.3 verify-4.1 verify-4.2 verify-4.3 verify-4.3-chain verify-fingerprint verify-4.4 verify-updater verify-5.1 verify-5.2 verify-6.1 verify-6.2 verify-6.2.5 verify-6.2.6 verify-6.2.7 verify-6.3.2 verify-rc clean clean-all

all: ensure-engine ensure-mihomo build-engine-host build-desktop

build-guest:
	./guest-image/spike/build-spike-image.sh $(GUEST_DIR)

$(GUEST_ARTIFACTS): $(GUEST_SOURCES)
	./guest-image/spike/build-spike-image.sh $(GUEST_DIR)

ensure-guest: $(GUEST_ARTIFACTS)

build-engine:
	./guest-image/engine/build-engine-image.sh $(ENGINE_DIR)

check-engine-cache:
	./guest-image/engine/build-engine-image.sh --check-cache $(ENGINE_DIR)

ensure-engine:
	./guest-image/engine/build-engine-image.sh --ensure $(ENGINE_DIR)

ensure-mihomo:
	./scripts/fetch-mihomo.sh $(MIHOMO_DIR)

build-app:
	swift build -c release --product $(APP_NAME)
	mkdir -p $(APP_BUNDLE)/Contents/MacOS
	cp .build/release/$(APP_NAME) $(APP_BIN)
	cp Resources/Info.plist $(APP_BUNDLE)/Contents/Info.plist
	$(MAKE) sign

build-engine-host:
	swift build -c release --product $(ENGINE_HOST_NAME)
	codesign --force --sign - \
		--entitlements Resources/GuluguluCage.entitlements \
		$(ENGINE_HOST_BIN)
	codesign --verify --strict $(ENGINE_HOST_BIN)
	cp $(ENGINE_HOST_BIN) .build/$(ENGINE_HOST_NAME)
	codesign --force --sign - \
		--entitlements Resources/GuluguluCage.entitlements \
		.build/$(ENGINE_HOST_NAME)
	codesign --verify --strict .build/$(ENGINE_HOST_NAME)

sign:
	codesign --force --sign - \
		--entitlements Resources/GuluguluCage.entitlements \
		$(APP_BUNDLE)
	codesign --verify --strict $(APP_BUNDLE)

build-desktop: ensure-mihomo
	@if [ ! -x "$(DESKTOP_DIR)/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" ]; then \
		echo "==> Installing Electron desktop dependencies (arm64)..."; \
		cd $(DESKTOP_DIR) && npm install; \
		if [ ! -x "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" ]; then \
			node node_modules/electron/install.js; \
		fi; \
	fi
	cd $(DESKTOP_DIR) && npm run build

build-icon:
	./scripts/generate-app-icon.sh Resources/GuluguluCage.icns

package-dmg: ensure-mihomo
	./scripts/package-dmg.sh

run-desktop: ensure-engine build-engine-host build-desktop
	$(ELECTRON_BIN) $(DESKTOP_DIR) --repo-root "$(CURDIR)" $(RUN_ARGS)

run: ensure-guest build-app
	$(APP_BIN) --repo-root "$(CURDIR)" $(RUN_ARGS)

run-spike: run

verify-0.1: ensure-guest build-app
	./scripts/verify-step-0.1.sh

verify-0.2: ensure-guest build-app
	./scripts/verify-step-0.2.sh $(VERIFY_ARGS)

verify-0.3: ensure-guest build-app
	./scripts/verify-step-0.3.sh $(VERIFY_ARGS)

verify-1.1: ensure-engine build-app
	./scripts/verify-step-1.1.sh $(VERIFY_ARGS)

verify-1.2: ensure-engine build-engine-host
	./scripts/verify-step-1.2.sh $(VERIFY_ARGS)

verify-1.3: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-1.3.sh $(VERIFY_ARGS)

verify-1.4: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-1.4.sh $(VERIFY_ARGS)

verify-1.5: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-1.5.sh $(VERIFY_ARGS)

verify-2.1: ensure-engine build-engine-host
	./scripts/verify-step-2.1.sh $(VERIFY_ARGS)

verify-2.2: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-2.2.sh $(VERIFY_ARGS)

verify-2.3: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-2.3.sh $(VERIFY_ARGS)

verify-2.4: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-2.4.sh $(VERIFY_ARGS)

verify-2.5: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-2.5.sh $(VERIFY_ARGS)

verify-3.1: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-3.1.sh $(VERIFY_ARGS)

verify-3.2: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-3.2.sh $(VERIFY_ARGS)

verify-3.3: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-3.3.sh $(VERIFY_ARGS)

verify-4.1: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-4.1.sh $(VERIFY_ARGS)

verify-4.2: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-4.2.sh $(VERIFY_ARGS)

verify-4.3: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-4.3.sh $(VERIFY_ARGS)

verify-4.3-chain: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-4.3-chain.sh $(VERIFY_ARGS)

verify-fingerprint: ensure-engine build-engine-host build-desktop
	./scripts/verify-fingerprint.sh $(VERIFY_ARGS)

verify-4.4: ensure-engine build-engine-host build-desktop
	./scripts/verify-step-4.4.sh $(VERIFY_ARGS)

verify-updater: ensure-engine build-engine-host build-desktop
	./scripts/verify-updater.sh $(VERIFY_ARGS)

verify-5.1: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-5.1.sh $(VERIFY_ARGS)

verify-5.2: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-5.2.sh $(VERIFY_ARGS)

verify-6.1: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-6.1.sh $(VERIFY_ARGS)

verify-6.2: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-6.2.sh $(VERIFY_ARGS)

verify-6.2.5: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-6.2.5.sh $(VERIFY_ARGS)

verify-6.2.6: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-6.2.6.sh $(VERIFY_ARGS)

verify-6.2.7: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-6.2.7.sh $(VERIFY_ARGS)

verify-6.3.2: ensure-engine build-engine-host ensure-mihomo build-desktop
	./scripts/verify-step-6.3.2.sh $(VERIFY_ARGS)

verify-rc: verify-6.2.6 verify-6.2.7

clean:
	rm -rf $(APP_BUNDLE) $(ENGINE_HOST_BIN) .build/$(ENGINE_HOST_NAME) .build/package $(DESKTOP_DIR)/dist dist
	swift package clean

clean-all: clean
	rm -rf $(GUEST_DIR) $(ENGINE_DIR) $(MIHOMO_DIR)
