#!/bin/sh -p
# Starts tools/playwright-arcmod.ts, safe from what's in the current folder and environment (tools/isolated.sh).
#   tools/playwright-arcmod.sh /absolute/path/to/bun
# -p keeps the shell itself from taking functions or a start file from the environment.
script=playwright-arcmod.ts
. "$(/usr/bin/dirname "$0")/isolated.sh"
