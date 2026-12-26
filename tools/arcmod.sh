#!/bin/sh -p
# Starts the arcmod command (tools/arcmod-bun.ts), safe from what's in the current folder and environment (tools/isolated.sh).
#   tools/arcmod.sh /absolute/path/to/bun <command>
# -p keeps the shell itself from taking functions or a start file from the environment.
script=arcmod-bun.ts
. "$(/usr/bin/dirname "$0")/isolated.sh"
