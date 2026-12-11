SHELL := /bin/bash

APP_NAME := GuluguluSpikeApp
APP_BUNDLE := .build/GuluguluSpike.app
APP_BIN := $(APP_BUNDLE)/Contents/MacOS/$(APP_NAME)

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
ENGINE_ARTIFACTS := \
	$(ENGINE_DIR)/vmlinuz \
	$(ENGINE_DIR)/initrd.img \
	$(ENGINE_DIR)/rootfs.ext4 \
	$(ENGINE_DIR)/gulugulu-engine-arm64.tar.zst \
	$(ENGINE_DIR)/manifest.json
ENGINE_SOURCES := \
	guest-image/engine/Dockerfile \
	guest-image/engine/build-engine-image.sh \
	guest-image/engine/src/cage-wl-secctx.c \
	guest-image/engine/overlay/sbin/engine-init \
	guest-image/engine/overlay/usr/local/bin/gulugulu-engined \
	guest-image/engine/overlay/etc/profile.d/gulugulu-wayland-ime.sh \
	guest-image/engine/overlay/etc/sway/config \
	guest-image/engine/overlay/etc/skel/.config/fcitx5/profile \
	guest-image/engine/overlay/etc/skel/.config/fcitx5/config \
	guest-image/engine/overlay/etc/skel/.config/fcitx5/conf/classicui.conf \
	guest-image/engine/overlay/etc/chromium/policies/managed/gulugulu_lock.json

.PHONY: all build-guest ensure-guest build-engine ensure-engine build-app sign run run-spike run-engine verify-0.1 verify-0.2 verify-0.3 verify-1.1 verify-1.2 clean clean-all

all: ensure-guest build-app

build-guest:
	./guest-image/spike/build-spike-image.sh $(GUEST_DIR)

$(GUEST_ARTIFACTS): $(GUEST_SOURCES)
	./guest-image/spike/build-spike-image.sh $(GUEST_DIR)

ensure-guest: $(GUEST_ARTIFACTS)

build-engine:
	./guest-image/engine/build-engine-image.sh $(ENGINE_DIR)

$(ENGINE_ARTIFACTS): $(ENGINE_SOURCES)
	./guest-image/engine/build-engine-image.sh $(ENGINE_DIR)

ensure-engine: $(ENGINE_ARTIFACTS)

build-app:
	swift build -c release --product $(APP_NAME)
	mkdir -p $(APP_BUNDLE)/Contents/MacOS
	cp .build/release/$(APP_NAME) $(APP_BIN)
	cp Resources/Info.plist $(APP_BUNDLE)/Contents/Info.plist
	$(MAKE) sign

sign:
	codesign --force --sign - \
		--entitlements Resources/GuluguluCage.entitlements \
		$(APP_BUNDLE)
	codesign --verify --strict $(APP_BUNDLE)

run: ensure-guest build-app
	$(APP_BIN) --repo-root "$(CURDIR)" $(RUN_ARGS)

run-spike: run

run-engine: ensure-engine build-app
	@mkdir -p .build/engine-interactive
	@for f in vmlinuz initrd.img rootfs.ext4 manifest.json; do \
		if [ ! -f ".build/engine-interactive/$$f" ] || [ "$(ENGINE_DIR)/$$f" -nt ".build/engine-interactive/$$f" ]; then \
			cp -c "$(ENGINE_DIR)/$$f" ".build/engine-interactive/$$f" 2>/dev/null || cp "$(ENGINE_DIR)/$$f" ".build/engine-interactive/$$f"; \
		fi; \
	done
	$(APP_BIN) --engine --autostart --engine-dir "$(CURDIR)/.build/engine-interactive" --repo-root "$(CURDIR)" $(RUN_ARGS)

verify-0.1: ensure-guest build-app
	./scripts/verify-step-0.1.sh

verify-0.2: ensure-guest build-app
	./scripts/verify-step-0.2.sh $(VERIFY_ARGS)

verify-0.3: ensure-guest build-app
	./scripts/verify-step-0.3.sh $(VERIFY_ARGS)

verify-1.1: ensure-engine build-app
	./scripts/verify-step-1.1.sh $(VERIFY_ARGS)

verify-1.2: ensure-engine build-app
	./scripts/verify-step-1.2.sh $(VERIFY_ARGS)

clean:
	rm -rf $(APP_BUNDLE)
	swift package clean

clean-all: clean
	rm -rf $(GUEST_DIR) $(ENGINE_DIR) .build/engine-interactive
