#!/usr/bin/env bash
# Tests for deploy/autodeploy.sh, run in a sandbox: a local git origin, a checkout
# and an app dir owned by the current user, and stubs for curl (GitHub checks, the
# health URL, Discord), npm and systemctl. Nothing touches the machine it runs on.
#
#   bash deploy/test-autodeploy.sh            all cases
#   bash deploy/test-autodeploy.sh rollback   only cases whose name contains "rollback"
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/autodeploy.sh"
ONLY="${1:-}"
ROOT=$(mktemp -d); trap 'rm -rf "$ROOT"' EXIT
PASS=0; FAIL=0; CASE=
GIT_ID=(-c user.name=test -c user.email=test@example.invalid)
WEBHOOK="https://discord.invalid/api/webhooks/1/not-a-real-token"
ME=$(id -un)

ok()  { PASS=$((PASS+1)); echo "  ok    $CASE: $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL  $CASE: $1"; }
assert_eq() { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3 (got '$1', want '$2')"; fi; }
assert_contains() { if grep -qF -- "$2" <<<"$1"; then ok "$3"; else bad "$3 (missing '$2')"; fi; }
assert_not_contains() { if grep -qF -- "$2" <<<"$1"; then bad "$3 (found '$2')"; else ok "$3"; fi; }
t() { CASE=$1; }
case_() { [ -z "$ONLY" ] || [[ "$1" == *"$ONLY"* ]]; }

stub() {   # name: a stub in $SB/bin (body on stdin) with $SB baked in
  { echo '#!/usr/bin/env bash'; echo "SB=$SB"; cat; } > "$SB/bin/$1"; chmod +x "$SB/bin/$1"
}

setup() {
  SB=$(mktemp -d "$ROOT/sb.XXXX")
  mkdir -p "$SB"/{bin,state,ctl,systemd,app,home}
  : > "$SB/calls.log"

  # curl: GitHub check-runs, Discord (address from a -K config on stdin), health.
  stub curl <<'EOF'
cfg=; url=; data=
while [ $# -gt 0 ]; do
  case "$1" in
    -K) cfg=$(cat); shift ;;
    --data-binary) data=$2; shift ;;
    -H|--max-time|-o) shift ;;
    http*) url=$1 ;;
  esac
  shift
done
[ -n "$cfg" ] && url=$(sed -n 's/^url = "\(.*\)"$/\1/p' <<<"$cfg")
case "$url" in
  */check-runs*)
    echo "github $url" >> "$SB/calls.log"
    [ -f "$SB/ctl/github_down" ] && exit 22
    st=$(cat "$SB/ctl/ci" 2>/dev/null || echo success)
    case "$st" in
      pending) echo '{"check_runs":[{"status":"in_progress","conclusion":null,"started_at":"1"}]}' ;;
      none)    echo '{"check_runs":[]}' ;;
      *)       echo "{\"check_runs\":[{\"status\":\"completed\",\"conclusion\":\"$st\",\"started_at\":\"1\"}]}" ;;
    esac ;;
  https://discord.invalid/*)
    echo "discord $(cat "${data#@}")" >> "$SB/calls.log" ;;
  *)
    echo "health" >> "$SB/calls.log"
    [ -f "$SB/ctl/health_down" ] && exit 7
    [ -f "$SB/ctl/bad_version" ] && [ "$(cat "$SB/app/server.txt")" = "$(cat "$SB/ctl/bad_version")" ] && exit 7
    exit 0 ;;
esac
EOF
  stub systemctl <<<'echo "systemctl $*" >> "$SB/calls.log"'
  stub npm <<'EOF'
echo "npm $*" >> "$SB/calls.log"
[ "$1 $2" = "run build" ] && [ -f "$SB/ctl/build_fail" ] && [ "$(cat server.txt)" = "$(cat "$SB/ctl/build_fail")" ] && exit 1
exit 0
EOF

  git init -q --bare -b master "$SB/origin.git"
  git clone -q "$SB/origin.git" "$SB/dev" 2>/dev/null
  git -C "$SB/dev" checkout -q -b master
  mkdir -p "$SB/dev/deploy"
  echo v1 > "$SB/dev/server.txt"
  echo '{"lockfileVersion":3}' > "$SB/dev/package-lock.json"
  echo "unit v1" > "$SB/dev/deploy/3speak-mcp.service"
  cp "$SCRIPT" "$SB/dev/deploy/autodeploy.sh"
  cp "$HERE/3speak-mcp-autodeploy.service" "$HERE/3speak-mcp-autodeploy.timer" "$SB/dev/deploy/"
  printf 'node_modules\ndist\n.env\n' > "$SB/dev/.gitignore"
  git -C "$SB/dev" add -A; git -C "$SB/dev" "${GIT_ID[@]}" commit -qm v1
  git -C "$SB/dev" push -q origin master
  git clone -q -b master "$SB/origin.git" "$SB/repo"
  cp "$SB/dev/deploy/"*.service "$SB/dev/deploy/"*.timer "$SB/systemd/"

  # The app dir as a manual deploy left it: code, modules, build, settings, data.
  rsync -a --exclude /.git "$SB/repo/" "$SB/app/"
  mkdir -p "$SB/app"/{node_modules,dist,data}
  echo built-v1 > "$SB/app/dist/server.js"
  echo keep > "$SB/app/data/mcp.sqlite"
  echo "DISCORD_WEBHOOK_URL=\"$WEBHOOK\"" > "$SB/app/.env"
  LIVE0=$(git -C "$SB/repo" rev-parse HEAD)
}

commit() {   # path content: a new commit on origin/master, prints its sha
  mkdir -p "$(dirname "$SB/dev/$1")"
  echo "$2" > "$SB/dev/$1"
  git -C "$SB/dev" add -A; git -C "$SB/dev" "${GIT_ID[@]}" commit -qm "change $1"
  git -C "$SB/dev" push -q origin master 2>/dev/null
  git -C "$SB/dev" rev-parse HEAD
}

run() {
  env -i PATH="$SB/bin:/usr/bin:/bin" HOME="$SB/home" \
    REPO_DIR="${REPO_DIR_OVERRIDE-$SB/repo}" REPO_URL="$SB/origin.git" GITHUB_API=https://api.github.invalid \
    APP_DIR="$SB/app" APP_USER="$ME" NODE_BIN="$SB/bin" SYSTEMD_DIR="$SB/systemd" \
    STATE_DIR="$SB/state" LOCK_FILE="$SB/lock" HEALTH_WAIT_SEC=1 HEALTH_INTERVAL=0.2 SELF="$SCRIPT" \
    DEFAULTS_FILE="$SB/no-defaults" bash "$SCRIPT" "$@" 2>&1
}
install_run() {   # deploy/install-autodeploy.sh against the sandbox (as a normal user)
  env -i PATH="$SB/bin:/usr/bin:/bin" HOME="$SB/home" ${INSTALL_AS_ROOT_CHECK:-INSTALL_AUTODEPLOY_TEST=1} \
    SBIN_DIR="$SB/sbin" SYSTEMD_DIR="$SB/systemd" DEFAULTS_FILE="$SB/defaults" APP_DIR="$SB/app" APP_USER="$ME" \
    REPO_URL="$SB/origin.git" GITHUB_API=https://api.github.invalid STATE_DIR="$SB/state" \
    bash "$HERE/install-autodeploy.sh" "$SB/repo" 2>&1
}
head_sha() { git -C "$SB/repo" rev-parse HEAD; }
calls() { cat "$SB/calls.log"; }

if case_ "noop"; then t noop; setup
  out=$(run); rc=$?
  assert_eq "$rc" 0 "exit 0"
  assert_eq "$out" "" "says nothing"
  assert_not_contains "$(calls)" "github" "no GitHub call without a new commit"
fi

if case_ "ci pending"; then t "ci pending"; setup
  echo pending > "$SB/ctl/ci"; commit server.txt v2 >/dev/null
  out=$(run)
  assert_contains "$out" "waiting for CI" "waits"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
  out=$(run)
  assert_eq "$out" "" "logs the wait once"
fi

if case_ "ci none"; then t "ci none"; setup
  echo none > "$SB/ctl/ci"; commit server.txt v2 >/dev/null
  out=$(run)
  assert_contains "$out" "check ci-ok: none" "no check yet = waiting"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
fi

if case_ "ci failed rerun"; then t "ci failed rerun"; setup
  echo failure > "$SB/ctl/ci"; target=$(commit server.txt v2)
  out=$(run)
  assert_contains "$out" "CI did not pass" "refuses a failed check"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
  assert_eq "$(cat "$SB/state/failed" 2>/dev/null)" "" "not remembered as failed"
  echo success > "$SB/ctl/ci"
  out=$(run)
  assert_contains "$out" "deployed ${target:0:7}" "a passing re-run deploys it"
fi

if case_ "deploy ok"; then t "deploy ok"; setup
  target=$(commit server.txt v2)
  out=$(run); rc=$?
  assert_eq "$rc" 0 "exit 0"
  assert_contains "$out" "deploying ${LIVE0:0:7} -> ${target:0:7}" "says what it deploys"
  assert_contains "$out" "deployed ${target:0:7}" "deployed"
  assert_eq "$(head_sha)" "$target" "checkout fast-forwarded"
  assert_eq "$(cat "$SB/app/server.txt")" v2 "app dir has the new code"
  assert_eq "$(cat "$SB/app/data/mcp.sqlite")" keep "data/ untouched"
  assert_contains "$(cat "$SB/app/.env")" "DISCORD_WEBHOOK_URL" ".env untouched"
  assert_eq "$(cat "$SB/app/dist/server.js")" built-v1 "dist/ not deleted by the copy"
  assert_eq "$([ -e "$SB/app/.git" ] && echo yes || echo no)" no "no .git in the app dir"
  assert_contains "$(calls)" "npm run build" "built"
  assert_not_contains "$(calls)" "npm ci" "no npm ci when the lockfile did not change"
  assert_contains "$(calls)" "systemctl restart 3speak-mcp.service" "restarted"
  assert_contains "$(calls)" "systemctl start 3speak-mcp-knowledge.service" "knowledge sync started"
  assert_eq "$(cat "$SB/state/deployed")" "$target" "remembers the deployed commit"
  assert_contains "$(calls)" "discord" "Discord notice sent"
  assert_contains "$(calls)" "deployed ${target:0:7}" "notice names the commit"
  assert_not_contains "$out" "not-a-real-token" "webhook address never printed"
  out=$(run)
  assert_eq "$out" "" "next tick does nothing"
fi

if case_ "lockfile"; then t lockfile; setup
  commit package-lock.json '{"lockfileVersion":3,"changed":true}' >/dev/null
  run >/dev/null
  assert_contains "$(calls)" "npm ci" "npm ci when the lockfile changed"
fi

if case_ "no modules"; then t "no modules"; setup
  rm -rf "$SB/app/node_modules"; commit server.txt v2 >/dev/null
  run >/dev/null
  assert_contains "$(calls)" "npm ci" "npm ci when node_modules is missing"
fi

if case_ "build fail rollback"; then t "build fail rollback"; setup
  echo v2 > "$SB/ctl/build_fail"; target=$(commit server.txt v2)
  out=$(run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "FAILED, rolling back" "reports the failure"
  assert_contains "$out" "rolled back to ${LIVE0:0:7}" "rolled back"
  assert_eq "$(head_sha)" "$LIVE0" "checkout back on the old commit"
  assert_eq "$(cat "$SB/app/server.txt")" v1 "app dir has the old code again"
  assert_eq "$(cat "$SB/state/failed")" "$target" "remembers the failed commit"
  assert_contains "$(calls)" "rolled back" "Discord notice for the rollback"
  : > "$SB/calls.log"
  out=$(run)
  assert_eq "$out" "" "does not retry the failed commit"
  assert_not_contains "$(calls)" "npm" "no build for the failed commit"
  next=$(commit server.txt v3)
  out=$(run)
  assert_contains "$out" "deployed ${next:0:7}" "the next merge deploys"
fi

if case_ "health fail rollback"; then t "health fail rollback"; setup
  echo v2 > "$SB/ctl/bad_version"; target=$(commit server.txt v2)
  out=$(run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "did not answer" "health check failed"
  assert_contains "$out" "rolled back to ${LIVE0:0:7}" "rolled back"
  assert_eq "$(cat "$SB/app/server.txt")" v1 "app dir has the old code again"
  assert_not_contains "$(calls)" "systemctl start 3speak-mcp-knowledge.service" "no knowledge sync on a failed deploy"
fi

if case_ "rollback failed"; then t "rollback failed"; setup
  touch "$SB/ctl/health_down"; commit server.txt v2 >/dev/null
  out=$(run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "ROLLBACK FAILED" "says the rollback failed"
  assert_contains "$(calls)" "manual look" "Discord notice asks for a manual look"
fi

if case_ "dirty refuse"; then t "dirty refuse"; setup
  commit server.txt v2 >/dev/null
  echo hand-edit > "$SB/repo/server.txt"
  out=$(run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "local changes" "refuses a dirty checkout"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
  assert_eq "$(cat "$SB/app/server.txt")" v1 "app dir untouched"
  out=$(run)
  assert_not_contains "$out" "local changes" "logs the refusal once"
fi

if case_ "not ancestor"; then t "not ancestor"; setup
  commit server.txt v2 >/dev/null
  echo local > "$SB/repo/local.txt"
  git -C "$SB/repo" add -A; git -C "$SB/repo" "${GIT_ID[@]}" commit -qm local
  out=$(run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "not an ancestor" "refuses local commits"
  assert_eq "$(cat "$SB/app/server.txt")" v1 "app dir untouched"
fi

if case_ "unit change"; then t "unit change"; setup
  target=$(commit deploy/3speak-mcp.service "unit v2")
  out=$(run)
  assert_contains "$out" "deployed ${target:0:7}" "code still deployed"
  assert_contains "$out" "NOT installed: 3speak-mcp.service" "warns about the changed unit"
  assert_eq "$(cat "$SB/systemd/3speak-mcp.service")" "unit v1" "installed unit untouched"
  assert_not_contains "$(calls)" "daemon-reload" "no daemon-reload"
  assert_contains "$(calls)" "were NOT installed" "Discord notice about the unit"
fi

if case_ "deployer change"; then t "deployer change"; setup
  commit deploy/autodeploy.sh "# changed" >/dev/null
  out=$(run)
  assert_contains "$out" "deploy/autodeploy.sh (installed copy" "warns that the deployer itself changed"
fi

if case_ "github down"; then t "github down"; setup
  touch "$SB/ctl/github_down"; commit server.txt v2 >/dev/null
  out=$(run); rc=$?
  assert_eq "$rc" 0 "exit 0"
  assert_contains "$out" "GitHub API not answering" "says so"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
fi

if case_ "lock busy"; then t "lock busy"; setup
  commit server.txt v2 >/dev/null
  ( flock 9; sleep 3 ) 9>"$SB/lock" &
  holder=$!; sleep 0.5
  out=$(run)
  kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
  assert_contains "$out" "another deploy is running" "skips while locked"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
fi

if case_ "no repo dir"; then t "no repo dir"; setup
  out=$(REPO_DIR_OVERRIDE="" run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "REPO_DIR is not set" "says what is missing"
fi

if case_ "no webhook"; then t "no webhook"; setup
  rm -f "$SB/app/.env"; commit server.txt v2 >/dev/null
  out=$(run)
  assert_contains "$out" "deployed" "deployed"
  assert_not_contains "$(calls)" "discord" "no Discord notice without a webhook"
fi

if case_ "check up to date"; then t "check up to date"; setup
  out=$(run --check); rc=$?
  assert_eq "$rc" 0 "exit 0"
  assert_contains "$out" "next:       up to date" "nothing to deploy"
fi

if case_ "check pending deploy"; then t "check pending deploy"; setup
  target=$(commit server.txt v2)
  out=$(run --check)
  assert_contains "$out" "CI:         ci-ok on ${target:0:7}: completed / success" "shows the CI result"
  assert_contains "$out" "the timer deploys ${target:0:7}" "says what the timer will do"
  assert_eq "$(head_sha)" "$LIVE0" "checkout not moved"
  assert_eq "$(cat "$SB/app/server.txt")" v1 "app dir untouched"
  assert_eq "$(ls "$SB/state")" "" "no state written"
  assert_not_contains "$(calls)" "systemctl" "no systemctl call"
  assert_not_contains "$(calls)" "npm" "no build"
fi

if case_ "check blocked"; then t "check blocked"; setup
  commit server.txt v2 >/dev/null
  echo hand-edit > "$SB/repo/server.txt"
  out=$(run --check)
  assert_contains "$out" "BLOCKED: tracked files" "reports the dirty checkout"
fi

if case_ "check usage"; then t "check usage"; setup
  out=$(run --deploy-now); rc=$?
  assert_eq "$rc" 2 "unknown option refused"
fi

if case_ "install"; then t install; setup
  out=$(install_run); rc=$?
  assert_eq "$rc" 0 "exit 0"
  [ "$rc" = 0 ] || sed 's/^/      | /' <<<"$out"
  assert_eq "$(cmp -s "$SB/sbin/3speak-mcp-autodeploy" "$SB/repo/deploy/autodeploy.sh" && echo same)" same "installs the deployer copy"
  assert_eq "$([ -x "$SB/sbin/3speak-mcp-autodeploy" ] && echo yes)" yes "deployer is executable"
  assert_eq "$(cmp -s "$SB/systemd/3speak-mcp-autodeploy.timer" "$SB/repo/deploy/3speak-mcp-autodeploy.timer" && echo same)" same "installs the timer"
  assert_contains "$(cat "$SB/defaults")" "REPO_DIR=$SB/repo" "settings name the checkout"
  assert_contains "$(calls)" "systemctl daemon-reload" "daemon-reload"
  assert_contains "$(calls)" "systemctl enable --now 3speak-mcp-autodeploy.timer" "timer enabled"
  assert_contains "$out" "next:       up to date" "runs the read-only check"
  assert_contains "$out" "units:      installed copies match" "check sees no unit drift"
  assert_eq "$(head_sha)" "$LIVE0" "install deploys nothing"
fi

if case_ "install rerun"; then t "install rerun"; setup
  install_run >/dev/null
  echo "#HEALTH_WAIT_SEC=90 mine" >> "$SB/defaults"
  out=$(install_run); rc=$?
  assert_eq "$rc" 0 "exit 0"
  assert_contains "$out" "kept the existing file" "says it kept the settings"
  assert_contains "$(cat "$SB/defaults")" "mine" "settings kept"
fi

if case_ "install refuses dirty"; then t "install refuses dirty"; setup
  echo hand-edit > "$SB/repo/server.txt"
  out=$(install_run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "local changes" "says why"
  assert_eq "$([ -e "$SB/sbin/3speak-mcp-autodeploy" ] && echo yes || echo no)" no "installs nothing"
fi

if case_ "install refuses branch"; then t "install refuses branch"; setup
  git -C "$SB/repo" checkout -q -b feature
  out=$(install_run); rc=$?
  assert_eq "$rc" 1 "exit 1"
  assert_contains "$out" "not master" "says why"
fi

if case_ "install needs root"; then t "install needs root"; setup
  if [ "$(id -u)" -ne 0 ]; then
    out=$(INSTALL_AS_ROOT_CHECK=NO_TEST_FLAG=1 install_run); rc=$?
    assert_eq "$rc" 1 "exit 1"
    assert_contains "$out" "run with sudo" "refuses without root"
  fi
fi

echo
echo "autodeploy tests: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
