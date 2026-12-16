#!/usr/bin/env bash
# Build HairHarpy 2 for macOS from the author's source: hhcli (headless) and the HairHarpy program (Vulkan via MoltenVK).
#   tools/hairharpy/setup.sh            clone (pinned) + patch + build both
#   tools/hairharpy/setup.sh --cli      only hhcli
# Needs Homebrew: brew install qt molten-vk vulkan-headers vulkan-loader glslang cmake ninja
# The HairHarpy source stays in .upstream/ (git-ignored): its license allows building and using it, not redistributing it.
set -euo pipefail
cd "$(dirname "$0")"
REV=273ed6203b3011eec17dcc8bb790315312be4f42   # HairHarpy 2.0.2
if [ ! -d .upstream/.git ]; then git clone -q https://github.com/Rackta/HairHarpy.git .upstream; fi
git -C .upstream fetch -q origin "$REV" 2>/dev/null || true
git -C .upstream checkout -q -f "$REV"
git -C .upstream apply "$PWD/patches/macos.patch"    # (std::from_chars for double is missing before macOS 26)
QT=$(brew --prefix qt)
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH="$QT"
cmake --build build
if [ "${1:-}" != "--cli" ]; then
  cmake -S .upstream -B build-gui -G Ninja -DCMAKE_BUILD_TYPE=Release -DHM_DEVTOOLS=OFF \
    -DCMAKE_PREFIX_PATH="$QT;$(brew --prefix vulkan-headers);$(brew --prefix molten-vk)"
  cmake --build build-gui --target HairHarpy
fi
echo "hhcli:     $(pwd)/build/hhcli"
[ -x build-gui/HairHarpy ] && echo "HairHarpy: $(pwd)/hairharpy [project.hairmesh]"
