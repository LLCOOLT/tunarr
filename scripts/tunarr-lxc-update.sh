#!/usr/bin/env bash
# tunarr-lxc-update.sh — build the LLCOOLT/tunarr fork from source and swap it in for a Tunarr
# that runs natively (as a systemd service) in a Debian or Ubuntu LXC.
#
#   tunarr-lxc-update.sh info       show what was detected about the installed Tunarr; changes nothing
#   tunarr-lxc-update.sh build      install the build tools, clone or update the fork, build it
#   tunarr-lxc-update.sh test       build, then start the new build on a spare port with a throwaway database
#   tunarr-lxc-update.sh update     build, test, back up, swap the new build in, restart, check (the default)
#   tunarr-lxc-update.sh rollback [DIR]   put back the programs and data saved by an update (the latest by default)
#
# Everything it finds can be overridden with environment variables, e.g.
#   SERVICE=tunarr PROGRAM=/opt/tunarr/tunarr DATA_DIR=/root/.local/share/tunarr PORT=8000 ./tunarr-lxc-update.sh
# Others: REPO_URL, BRANCH (main), SRC_DIR (/root/tunarr-src), BACKUP_ROOT (/root/tunarr-backups),
# TEST_PORT (18000), HEALTH_SECS (120, how long a restart may take to answer), WORKDIR (where
# Tunarr looks for its helper programs).
#
# Run it as root. An update stops Tunarr for as long as the swap takes (seconds), and rolls itself
# back if the new build does not come up healthy.

set -Eeuo pipefail

REPO_URL=${REPO_URL:-https://github.com/LLCOOLT/tunarr.git}
BRANCH=${BRANCH:-main}
SRC_DIR=${SRC_DIR:-/root/tunarr-src}
BACKUP_ROOT=${BACKUP_ROOT:-/root/tunarr-backups}
TEST_PORT=${TEST_PORT:-18000}
HEALTH_SECS=${HEALTH_SECS:-120}
NODE_MAJOR=22
TARGET=linux-x64

say()  { printf '\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33mwarning: %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31merror: %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run this as root"
[[ $(uname -m) == x86_64 ]] || die "this builds the ${TARGET} program, but this machine is $(uname -m)"

# ---------------------------------------------------------------------------------------------
# Detecting the installed Tunarr
# ---------------------------------------------------------------------------------------------

# Values read from the running process (most reliable) or, if it is stopped, from systemd.
declare -a RUN_ARGS=()
declare -A RUN_ENV=()

detect_service() {
  if [[ -n ${SERVICE:-} ]]; then return; fi
  local found
  found=$(systemctl list-unit-files --type=service --no-legend 2>/dev/null | awk '{print $1}' | grep -i '^tunarr' || true)
  [[ -n $found ]] || die "no systemd service named tunarr* found; set SERVICE=<name>"
  [[ $(wc -l <<<"$found") -eq 1 ]] || die "several tunarr services found ($(echo $found)); set SERVICE=<name>"
  SERVICE=${found%.service}
}

read_running_process() {
  local pid
  pid=$(systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || echo 0)
  [[ -n $pid && $pid != 0 && -r /proc/$pid/cmdline ]] || return 1
  local exe
  exe=$(readlink -f "/proc/$pid/exe")
  case $(basename "$exe") in
    node|nodejs|sh|bash|dash|dotenvx)
      die "the service runs Tunarr through $(basename "$exe"), not as its own program; set PROGRAM=<path of the tunarr program> and WORKDIR" ;;
  esac
  : "${PROGRAM:=$exe}"
  : "${WORKDIR:=$(readlink -f "/proc/$pid/cwd")}"
  mapfile -d '' -t RUN_ARGS < "/proc/$pid/cmdline"
  local kv
  while IFS= read -r -d '' kv; do RUN_ENV[${kv%%=*}]=${kv#*=}; done < "/proc/$pid/environ"
  return 0
}

read_systemd_unit() {
  local exec_start
  exec_start=$(systemctl show -p ExecStart --value "$SERVICE")
  # "{ path=/opt/tunarr/tunarr ; argv[]=/opt/tunarr/tunarr server --database /x ; ... }"
  local argv=${exec_start#*argv[]=}; argv=${argv%% ;*}
  read -r -a RUN_ARGS <<<"$argv"
  if [[ -z ${PROGRAM:-} ]]; then
    PROGRAM=$(sed -n 's/.*path=\([^ ;]*\).*/\1/p' <<<"$exec_start")
    [[ -n $PROGRAM ]] && PROGRAM=$(readlink -f "$PROGRAM")
  fi
  : "${WORKDIR:=$(systemctl show -p WorkingDirectory --value "$SERVICE")}"
  local kv
  for kv in $(systemctl show -p Environment --value "$SERVICE"); do RUN_ENV[${kv%%=*}]=${kv#*=}; done
}

arg_value() { # arg_value --long -s : the value after that option in the service's arguments
  local i
  for ((i = 0; i < ${#RUN_ARGS[@]}; i++)); do
    case ${RUN_ARGS[i]} in
      "$1"=*) echo "${RUN_ARGS[i]#*=}"; return ;;
      "$1"|"$2") echo "${RUN_ARGS[i + 1]:-}"; return ;;
    esac
  done
}

# Where the installed copy of a helper is, following Tunarr's own search order
# (MeilisearchService.ts, EtvNextBinaryResolver.ts): the env var, then WORKDIR/bin, then WORKDIR.
helper_path() {
  local name=$1 envp=${RUN_ENV[$2]:-} c
  local -a cands=()
  if [[ -n $envp ]]; then cands+=("$envp" "$envp/$name-$TARGET" "$envp/$name"); fi
  cands+=("$WORKDIR/bin/$name-$TARGET" "$WORKDIR/bin/$name" "$WORKDIR/$name-$TARGET" "$WORKDIR/$name")
  for c in "${cands[@]}"; do
    if [[ -f $c ]]; then readlink -f "$c"; return; fi
  done
  echo "$WORKDIR/$name-$TARGET" # none installed: put it where Tunarr will look
}

detect_install() {
  detect_service
  read_running_process || read_systemd_unit
  [[ -n ${PROGRAM:-} && -f $PROGRAM ]] || die "could not find the tunarr program of service $SERVICE; set PROGRAM=<path>"
  if file "$PROGRAM" 2>/dev/null | grep -q 'text'; then
    die "$PROGRAM is a script, not the tunarr program; set PROGRAM=<path of the program it starts>"
  fi
  if [[ -z ${WORKDIR:-} || $WORKDIR == / ]]; then
    WORKDIR=$(dirname "$PROGRAM")
    warn "the service sets no working directory; helpers will be looked for in $WORKDIR"
  fi
  local svc_user home
  svc_user=$(systemctl show -p User --value "$SERVICE"); svc_user=${svc_user:-root}
  home=$(getent passwd "$svc_user" | cut -d: -f6); home=${home:-/root}
  : "${DATA_DIR:=$(arg_value --database -d)}"
  : "${DATA_DIR:=${RUN_ENV[TUNARR_DATABASE_PATH]:-$home/.local/share/tunarr}}"
  : "${PORT:=$(arg_value --port -p)}"
  : "${PORT:=${RUN_ENV[TUNARR_SERVER_PORT]:-8000}}"
  CHECK_HOST=${RUN_ENV[TUNARR_BIND_ADDR]:-127.0.0.1}
  [[ $CHECK_HOST == 0.0.0.0 || $CHECK_HOST == :: ]] && CHECK_HOST=127.0.0.1
  MEILI_DEST=$(helper_path meilisearch TUNARR_MEILISEARCH_PATH)
  ETV_DEST=$(helper_path ersatztv-channel TUNARR_ERSATZTV_NEXT_PATH)
}

print_install() {
  cat <<EOF
service:        $SERVICE ($(systemctl is-active "$SERVICE" 2>/dev/null || true))
program:        $PROGRAM
working dir:    $WORKDIR
data:           $DATA_DIR $( [[ -d $DATA_DIR ]] && echo "($(du -sh "$DATA_DIR" | cut -f1))" || echo "(NOT FOUND)")
port:           $PORT
meilisearch:    $MEILI_DEST $( [[ -f $MEILI_DEST ]] || echo "(not installed yet)")
ersatztv:       $ETV_DEST $( [[ -f $ETV_DEST ]] || echo "(not installed yet)")
EOF
}

# ---------------------------------------------------------------------------------------------
# Building
# ---------------------------------------------------------------------------------------------

ensure_tools() {
  local need=()
  for t in git curl file; do command -v "$t" >/dev/null || need+=("$t"); done
  if ((${#need[@]})); then
    say "installing ${need[*]}"
    apt-get update -qq && apt-get install -y -qq "${need[@]}" ca-certificates
  fi
  if ! command -v node >/dev/null || [[ $(node -p 'process.versions.node.split(".")[0]') != "$NODE_MAJOR" ]]; then
    say "installing Node.js $NODE_MAJOR"
    curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
    apt-get install -y -qq nodejs
  fi
  command -v corepack >/dev/null || npm install -g corepack@latest
  corepack enable
  local mem_kb
  mem_kb=$(awk '/MemTotal|SwapTotal/ {s += $2} END {print s}' /proc/meminfo)
  ((mem_kb >= 3500000)) || warn "this container has $((mem_kb / 1024)) MB of memory and swap; the web build needs about 4 GB"
}

fetch_source() {
  if [[ -d $SRC_DIR/.git ]]; then
    say "updating $SRC_DIR ($BRANCH)"
    git -C "$SRC_DIR" fetch --quiet origin "$BRANCH"
    git -C "$SRC_DIR" checkout --quiet "$BRANCH"
    git -C "$SRC_DIR" merge --quiet --ff-only "origin/$BRANCH" ||
      die "$SRC_DIR has local changes that block the update; commit, stash or delete them"
  else
    say "cloning $REPO_URL into $SRC_DIR"
    git clone --quiet --branch "$BRANCH" "$REPO_URL" "$SRC_DIR"
  fi
  say "source at $(git -C "$SRC_DIR" log -1 --format='%h %s')"
}

build() {
  ensure_tools
  fetch_source
  cd "$SRC_DIR"
  : > .env; cp .env server/.env; cp .env web/.env
  say "installing dependencies"
  pnpm install --frozen-lockfile
  say "building the web interface"
  NODE_OPTIONS=--max-old-space-size=8192 pnpm turbo bundle --filter=@tunarr/web
  say "building the program"
  pnpm turbo make-bin -- --target "$TARGET" --no-include-version
  BIN_DIR=$SRC_DIR/server/bin
  local f
  for f in tunarr meilisearch ersatztv-channel; do
    [[ -x $BIN_DIR/$f-$TARGET ]] || die "the build did not produce $BIN_DIR/$f-$TARGET"
  done
  say "built $(du -h "$BIN_DIR/tunarr-$TARGET" | cut -f1) program in $BIN_DIR"
}

# ---------------------------------------------------------------------------------------------
# Checking
# ---------------------------------------------------------------------------------------------

# Wait for /api/version to answer on host:port; prints the answer. 401 counts as up (basic auth).
wait_for_tunarr() {
  local host=$1 port=$2 secs=$3 code i
  for ((i = 0; i < secs; i++)); do
    code=$(curl -s -o /tmp/tunarr-version.$$ -w '%{http_code}' --noproxy '*' "http://$host:$port/api/version" || true)
    if [[ $code == 200 ]]; then cat /tmp/tunarr-version.$$; rm -f /tmp/tunarr-version.$$; return 0; fi
    if [[ $code == 401 ]]; then echo "(answering; basic auth is on)"; rm -f /tmp/tunarr-version.$$; return 0; fi
    sleep 1
  done
  rm -f /tmp/tunarr-version.$$
  return 1
}

smoke_test() {
  say "starting the new build on port $TEST_PORT with a throwaway database"
  local db log pid
  db=$(mktemp -d /tmp/tunarr-test.XXXXXX); log=$db.log
  (cd "$BIN_DIR" && exec setsid "./tunarr-$TARGET" server --database "$db" --port "$TEST_PORT") >"$log" 2>&1 &
  pid=$!
  local answer ok=0
  if answer=$(wait_for_tunarr 127.0.0.1 "$TEST_PORT" 90); then ok=1; fi
  kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  sleep 2; kill -9 -- -"$pid" 2>/dev/null || true
  if ((ok)); then
    say "the new build answers: $answer"
    rm -rf "$db" "$log"
  else
    tail -n 30 "$log" >&2
    die "the new build did not start; its log is $log"
  fi
}

# ---------------------------------------------------------------------------------------------
# Swapping and rolling back
# ---------------------------------------------------------------------------------------------

# Copy SRC over DEST keeping DEST's owner, and record DEST in the backup's manifest first.
install_file() {
  local src=$1 dest=$2 backup=$3 n
  n=$(wc -l < "$backup/manifest" 2>/dev/null || echo 0)
  if [[ -e $dest ]]; then
    cp -a "$dest" "$backup/file.$n"
    printf 'file\t%s\tfile.%s\n' "$dest" "$n" >> "$backup/manifest"
  else
    printf 'new\t%s\t-\n' "$dest" >> "$backup/manifest"
  fi
  mkdir -p "$(dirname "$dest")"
  cp "$src" "$dest.new"
  [[ -e $dest ]] && chown --reference="$dest" "$dest.new"
  chmod 755 "$dest.new"
  mv -f "$dest.new" "$dest"
}

update() {
  detect_install
  print_install
  [[ -d $DATA_DIR ]] || die "the data folder $DATA_DIR does not exist; set DATA_DIR=<folder> (it holds db.db)"
  build
  smoke_test
  local backup
  backup=$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)
  mkdir -p "$backup"
  printf 'service\t%s\t-\ndata\t%s\tdata.tgz\n' "$SERVICE" "$DATA_DIR" > "$backup/manifest"
  say "stopping $SERVICE"
  systemctl stop "$SERVICE"
  say "backing up $DATA_DIR and the current programs to $backup"
  tar czf "$backup/data.tgz" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"
  install_file "$BIN_DIR/tunarr-$TARGET" "$PROGRAM" "$backup"
  install_file "$BIN_DIR/meilisearch-$TARGET" "$MEILI_DEST" "$backup"
  install_file "$BIN_DIR/ersatztv-channel-$TARGET" "$ETV_DEST" "$backup"
  say "starting $SERVICE"
  systemctl start "$SERVICE"
  local answer
  if answer=$(wait_for_tunarr "$CHECK_HOST" "$PORT" "$HEALTH_SECS") && systemctl is-active --quiet "$SERVICE"; then
    say "updated: $answer"
    say "the backup is $backup; undo with: $0 rollback $backup"
  else
    warn "the new build did not come up on port $PORT; rolling back"
    journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
    rollback "$backup"
    die "rolled back to the previous Tunarr"
  fi
}

rollback() {
  local backup=${1:-}
  if [[ -z $backup ]]; then
    backup=$(ls -1d "$BACKUP_ROOT"/*/ 2>/dev/null | sort | tail -n 1)
    backup=${backup%/}
  fi
  [[ -n $backup && -f $backup/manifest ]] || die "no backup found in $BACKUP_ROOT"
  local service
  service=$(awk -F'\t' '$1 == "service" {print $2}' "$backup/manifest")
  say "rolling back $service to $backup"
  systemctl stop "$service"
  local kind dest saved
  while IFS=$'\t' read -r kind dest saved; do
    case $kind in
      file) cp -a "$backup/$saved" "$dest" ;;
      new)  rm -f "$dest" ;;
      data)
        [[ -f $backup/$saved ]] || continue # an update stopped before its data backup
        rm -rf "$dest"
        tar xzf "$backup/$saved" -C "$(dirname "$dest")" ;;
    esac
  done < "$backup/manifest"
  systemctl start "$service"
  say "rolled back; $service is $(systemctl is-active "$service" || true)"
}

case ${1:-update} in
  info)     detect_install; print_install ;;
  build)    build ;;
  test)     build; smoke_test ;;
  update)   update ;;
  rollback) rollback "${2:-}" ;;
  -h|--help|help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown command: $1 (info, build, test, update, rollback)" ;;
esac
