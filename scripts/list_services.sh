#!/bin/bash

echo '{"listening":['
first=1
while IFS= read -r line; do
    [ "$first" -eq 0 ] && echo ","
    first=0
    port=$(echo "$line" | awk '{print $4}' | rev | cut -d: -f1 | rev)
    proc=$(echo "$line" | grep -oP '\("([^"]+)",pid=(\d+)' | head -1)
    name=$(echo "$proc" | cut -d'"' -f2)
    pid=$(echo "$proc" | grep -oP 'pid=\K\d+')
    addr=$(echo "$line" | awk '{print $4}')
    unit_raw=$(echo "$line" | grep -oP 'cgroup:\K\S+\.service' | head -1)
    unit="${unit_raw##*/}"
    echo -n "{\"port\":\"$port\",\"name\":\"${name:-unknown}\",\"pid\":\"${pid:-0}\",\"addr\":\"$addr\",\"unit\":\"$unit\"}"
done < <(ss -tlnpe 2>/dev/null | tail -n +2)
echo '],"systemd":['
first=1
while IFS= read -r line; do
    [ "$first" -eq 0 ] && echo ","
    first=0
    unit=$(echo "$line" | awk '{print $1}' | sed 's/.service//')
    active=$(echo "$line" | awk '{print $3}')
    desc=$(echo "$line" | awk '{$1=$2=$3=""; print $0}' | sed 's/^ *//')
    echo -n "{\"name\":\"$unit\",\"status\":\"$active\",\"desc\":\"$desc\",\"scope\":\"system\"}"
done < <(systemctl list-units --type=service --state=running --no-pager --plain --no-legend 2>/dev/null)
# unidades do usuario (systemctl --user): mesmo array, scope=user
while IFS= read -r line; do
    [ "$first" -eq 0 ] && echo ","
    first=0
    unit=$(echo "$line" | awk '{print $1}' | sed 's/.service//')
    active=$(echo "$line" | awk '{print $3}')
    desc=$(echo "$line" | awk '{$1=$2=$3=""; print $0}' | sed 's/^ *//')
    echo -n "{\"name\":\"$unit\",\"status\":\"$active\",\"desc\":\"$desc\",\"scope\":\"user\"}"
done < <(systemctl --user list-units --type=service --state=running --no-pager --plain --no-legend 2>/dev/null)
# unidades com falha (system): aparecem para o filtro do insight de falhas
while IFS= read -r line; do
    [ "$first" -eq 0 ] && echo ","
    first=0
    unit=$(echo "$line" | awk '{print $1}' | sed 's/.service//')
    active=$(echo "$line" | awk '{print $3}')
    desc=$(echo "$line" | awk '{$1=$2=$3=""; print $0}' | sed 's/^ *//')
    echo -n "{\"name\":\"$unit\",\"status\":\"failed\",\"desc\":\"$desc (unidade com falha)\",\"scope\":\"system\"}"
done < <(systemctl list-units --type=service --state=failed --no-pager --plain --no-legend 2>/dev/null)
echo ']}'
