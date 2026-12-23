#!/bin/zsh
set -eu
cd "${0:A:h}"
umask 077
P=${1:?Path to extracted pjproject 2.17}
swiftc transcribe.swift -o transcribe
clang++ -std=c++17 -O2 -DPJ_AUTOCONF=1 -DPJ_IS_BIG_ENDIAN=0 -DPJ_IS_LITTLE_ENDIAN=1 -I"$P/include" phone.cpp -L/opt/homebrew/opt/openssl@4/lib "$P"/lib/*.a -lssl -lcrypto -framework CoreAudio -framework CoreServices -framework AudioUnit -framework AudioToolbox -framework Foundation -framework AppKit -framework AVFoundation -framework CoreGraphics -framework QuartzCore -framework CoreVideo -framework CoreMedia -framework Metal -framework MetalKit -framework VideoToolbox -o phone
