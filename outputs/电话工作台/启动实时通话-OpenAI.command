#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}/../../work/电话工作台/Callcentric"
exec $HOME/Projects/runtime-environment/tools/common/local-tools python -BS live.py --openai
