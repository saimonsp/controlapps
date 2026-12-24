#!/bin/bash
export LC_ALL=C

json_esc() {
    local s="$1"
    s="${s//\\/\\\\}"
    s="${s//\"/\\\"}"
    s="${s//$'\n'/ }"
    s="${s//$'\r'/}"
    s="${s//$'\t'/ }"
    printf '%s' "$s"
}

echo '{"listening":['
first=1
while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$first" -eq 0 ] && echo ","
    first=0
    port=$(echo "$line" | awk '{print $4}' | rev | cut -d: -f1 | rev)
    proc=$(echo "$line" | grep -oP '\("([^"]+)",pid=(\d+)' | head -1)
    name=$(echo "$proc" | cut -d'"' -f2)
    pid=$(echo "$proc" | grep -oP 'pid=\K\d+')
    addr=$(echo "$line" | awk '{print $4}')
    unit_raw=$(echo "$line" | grep -oP 'cgroup:\K\S+\.service' | head -1)
    unit="${unit_raw##*/}"
    printf '{"port":"%s","name":"%s","pid":"%s","addr":"%s","unit":"%s"}' \
        "$(json_esc "$port")" "$(json_esc "${name:-unknown}")" "$(json_esc "${pid:-0}")" "$(json_esc "$addr")" "$(json_esc "$unit")"
done < <(ss -tlnpe 2>/dev/null | tail -n +2)
echo '],"systemd":['
first=1
while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$first" -eq 0 ] && echo ","
    first=0
    unit=$(echo "$line" | awk '{print $1}' | sed 's/\.service$//')
    active=$(echo "$line" | awk '{print $3}')
    desc=$(echo "$line" | awk '{$1=$2=$3=""; print $0}' | sed 's/^ *//')
    printf '{"name":"%s","status":"%s","desc":"%s","scope":"system"}' \
        "$(json_esc "$unit")" "$(json_esc "$active")" "$(json_esc "$desc")"
done < <(systemctl list-units --type=service --state=running --no-pager --plain --no-legend 2>/dev/null)
# unidades do usuario (systemctl --user): mesmo array, scope=user
while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$first" -eq 0 ] && echo ","
    first=0
    unit=$(echo "$line" | awk '{print $1}' | sed 's/\.service$//')
    active=$(echo "$line" | awk '{print $3}')
    desc=$(echo "$line" | awk '{$1=$2=$3=""; print $0}' | sed 's/^ *//')
    printf '{"name":"%s","status":"%s","desc":"%s","scope":"user"}' \
        "$(json_esc "$unit")" "$(json_esc "$active")" "$(json_esc "$desc")"
done < <(systemctl --user list-units --type=service --state=running --no-pager --plain --no-legend 2>/dev/null)
# unidades com falha (system): aparecem para o filtro do insight de falhas
while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$first" -eq 0 ] && echo ","
    first=0
    unit=$(echo "$line" | awk '{print $1}' | sed 's/\.service$//')
    desc=$(echo "$line" | awk '{$1=$2=$3=""; print $0}' | sed 's/^ *//')
    printf '{"name":"%s","status":"failed","desc":"%s (unidade com falha)","scope":"system"}' \
        "$(json_esc "$unit")" "$(json_esc "$desc")"
done < <(systemctl list-units --type=service --state=failed --no-pager --plain --no-legend 2>/dev/null)
echo ']}'
