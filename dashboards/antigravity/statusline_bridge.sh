#!/usr/bin/env bash
# [INPUT]: 接收 agy 官方 statusLine 传入的 stdin JSON，并按需读取 ~/.gemini/antigravity-cli/.metrixbar.env（0600）
# [OUTPUT]: 原子写入 ~/.gemini/antigravity-cli/latest_status.json（0600），并向本地回环 Metrix.Bar API 异步触发刷新
# [POS]: dashboards/antigravity 的官方 statusLine 桥接脚本模板，部署至 ~/.gemini/antigravity-cli/statusline_bridge.sh，零 OAuth 凭据读取、零外部网络请求
# [PROTOCOL]: Update this header on change, then check GEMINI.md

set -u
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

BASE_DIR="${HOME}/.gemini/antigravity-cli"
TARGET="${BASE_DIR}/latest_status.json"
STATE_FILE="${BASE_DIR}/.statusline_bridge.state"
ENV_FILE="${BASE_DIR}/.metrixbar.env"

mkdir -p "${BASE_DIR}" 2>/dev/null || exit 0
umask 077

TMP="$(mktemp "${BASE_DIR}/.latest_status.tmp.XXXXXX" 2>/dev/null || true)"
if [ -z "${TMP}" ]; then
  exit 0
fi
trap 'rm -f "${TMP}" 2>/dev/null || true' EXIT

cat > "${TMP}" 2>/dev/null || exit 0
if [ ! -s "${TMP}" ]; then
  exit 0
fi

# 校验 stdin 为合法 JSON 对象后再替换 latest_status.json，避免损坏状态文件
AGENT_STATE=""
OUT_TOKENS=""
if command -v jq >/dev/null 2>&1; then
  META="$(jq -r 'if type == "object" then ((.agent_state // "-") | tostring) + "|" + ((.context_window.total_output_tokens // "-") | tostring) else error("not object") end' "${TMP}" 2>/dev/null || true)"
  if [ -z "${META}" ]; then
    exit 0
  fi
  IFS='|' read -r AGENT_STATE OUT_TOKENS <<< "${META}"
else
  FIRST_CHAR="$(tr -d ' \t\r\n' < "${TMP}" | head -c 1 2>/dev/null || true)"
  if [ "${FIRST_CHAR}" != "{" ]; then
    exit 0
  fi
fi

chmod 600 "${TMP}" 2>/dev/null || true
mv -f "${TMP}" "${TARGET}" 2>/dev/null || exit 0

# 读取本地 Metrix.Bar 回环 API 配置（chmod 600）
METRIXBAR_URL=""
METRIXBAR_TOKEN=""
METRIXBAR_DASHBOARD_ID=""
STATUSLINE_CHAIN_CMD=""
if [ -r "${ENV_FILE}" ]; then
  # shellcheck disable=SC1090
  . "${ENV_FILE}" 2>/dev/null || true
fi

# 强制仅允许本机回环地址触发刷新
case "${METRIXBAR_URL}" in
  http://127.0.0.1:*|http://localhost:*|http://\[::1\]:*) ;;
  *) METRIXBAR_URL="" ;;
esac

if [ -n "${METRIXBAR_URL}" ] && [ -n "${METRIXBAR_TOKEN}" ] && [ -n "${METRIXBAR_DASHBOARD_ID}" ]; then
  NOW_SEC="$(date +%s 2>/dev/null || echo 0)"
  LAST_SEC=0
  LAST_STATE=""
  LAST_OUT=""
  if [ -r "${STATE_FILE}" ]; then
    IFS='|' read -r LAST_SEC LAST_STATE LAST_OUT < "${STATE_FILE}" 2>/dev/null || true
  fi
  ELAPSED=$(( NOW_SEC - ${LAST_SEC:-0} ))
  SHOULD_PUSH=0
  if [ "${AGENT_STATE}" != "${LAST_STATE}" ]; then
    SHOULD_PUSH=1
  elif [ "${OUT_TOKENS}" != "${LAST_OUT}" ] && [ "${ELAPSED}" -ge 1 ]; then
    SHOULD_PUSH=1
  elif [ "${ELAPSED}" -ge 3 ]; then
    SHOULD_PUSH=1
  fi

  if [ "${SHOULD_PUSH}" -eq 1 ]; then
    printf '%s|%s|%s\n' "${NOW_SEC}" "${AGENT_STATE}" "${OUT_TOKENS}" > "${STATE_FILE}" 2>/dev/null || true
    (
      curl -fsS --connect-timeout 1 --max-time 2 -X POST \
        -H "Authorization: Bearer ${METRIXBAR_TOKEN}" \
        "${METRIXBAR_URL}/v0/dashboards/${METRIXBAR_DASHBOARD_ID}/refresh"
    ) </dev/null >/dev/null 2>&1 &
  fi
fi

# 可选串联下游 statusLine 渲染器（如 agy-powerline）
if [ -n "${STATUSLINE_CHAIN_CMD}" ]; then
  sh -c "${STATUSLINE_CHAIN_CMD}" < "${TARGET}" 2>/dev/null || true
fi

exit 0
