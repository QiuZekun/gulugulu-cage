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

.PHONY: all build-guest ensure-guest build-engine ensure-engine check-engine-cache build-app sign run run-spike verify-0.1 verify-0.2 verify-0.3 verify-1.1 clean clean-all

all: ensure-guest build-app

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

verify-0.1: ensure-guest build-app
	./scripts/verify-step-0.1.sh

verify-0.2: ensure-guest build-app
	./scripts/verify-step-0.2.sh $(VERIFY_ARGS)

verify-0.3: ensure-guest build-app
	./scripts/verify-step-0.3.sh $(VERIFY_ARGS)

verify-1.1: ensure-engine build-app
	./scripts/verify-step-1.1.sh $(VERIFY_ARGS)

clean:
	rm -rf $(APP_BUNDLE)
	swift package clean

clean-all: clean
	rm -rf $(GUEST_DIR) $(ENGINE_DIR)
