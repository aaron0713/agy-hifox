#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/agy-hifox"

if [ ! -f "${SCRIPT_DIR}/plugin.json" ]; then
  echo "Error: plugin.json not found in ${SCRIPT_DIR}" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required to run HiFox Tasks plugin." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm is required to install runtime dependencies." >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}"

if [ "${SCRIPT_DIR}" != "${TARGET_DIR}" ]; then
  for item in \
    plugin.json \
    mcp_config.json \
    package.json \
    package-lock.json \
    server.mjs \
    proxy.mjs \
    cookie-jar.mjs \
    hifox-api.mjs \
    workspace-config.mjs \
    updater.mjs \
    README.md \
    install.sh \
    install.ps1 \
    .gitignore
  do
    if [ -f "${SCRIPT_DIR}/${item}" ]; then
      cp "${SCRIPT_DIR}/${item}" "${TARGET_DIR}/${item}"
    fi
  done

  for dir in assets rules dist src scripts docs; do
    if [ -d "${SCRIPT_DIR}/${dir}" ]; then
      rm -rf "${TARGET_DIR:?}/${dir}"
      cp -R "${SCRIPT_DIR}/${dir}" "${TARGET_DIR}/${dir}"
    fi
  done
fi

chmod +x "${TARGET_DIR}/install.sh"

if [ -f "${TARGET_DIR}/package-lock.json" ]; then
  npm ci --omit=dev --prefix "${TARGET_DIR}" || npm install --omit=dev --prefix "${TARGET_DIR}"
else
  npm install --omit=dev --prefix "${TARGET_DIR}"
fi

VERSION="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version || "0.0.0")' "${TARGET_DIR}/plugin.json")"
echo "Installed agy-hifox plugin v${VERSION} to ${TARGET_DIR}"
