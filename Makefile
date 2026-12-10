SHELL := /bin/bash

APP_NAME := GuluguluSpikeApp
APP_BUNDLE := .build/GuluguluSpike.app
APP_BIN := $(APP_BUNDLE)/Contents/MacOS/$(APP_NAME)
GUEST_DIR := .build/guest
GUEST_ARTIFACTS := $(GUEST_DIR)/vmlinuz $(GUEST_DIR)/initrd.img $(GUEST_DIR)/rootfs.ext4

.PHONY: all build-guest ensure-guest build-app sign run run-spike verify-0.1 clean clean-all

all: ensure-guest build-app

build-guest:
	./guest-image/spike/build-spike-image.sh $(GUEST_DIR)

$(GUEST_DIR)/vmlinuz $(GUEST_DIR)/initrd.img $(GUEST_DIR)/rootfs.ext4:
	./guest-image/spike/build-spike-image.sh $(GUEST_DIR)

ensure-guest: $(GUEST_ARTIFACTS)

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
	$(APP_BIN) --repo-root "$(CURDIR)"

run-spike: run

verify-0.1: ensure-guest build-app
	./scripts/verify-step-0.1.sh

clean:
	rm -rf $(APP_BUNDLE)
	swift package clean

clean-all: clean
	rm -rf $(GUEST_DIR)
