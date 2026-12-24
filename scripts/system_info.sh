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

num_or_zero() {
    if [[ "$1" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
        printf '%s' "$1"
    else
        printf '0'
    fi
}

# CPU
cpu_model=$(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs)
cpu_cores=$(num_or_zero "$(nproc 2>/dev/null)")
cpu_usage=$(num_or_zero "$(top -bn1 2>/dev/null | grep 'Cpu(s)' | awk '{printf "%.1f", $2 + $4}')")
load_1=$(num_or_zero "$(awk '{print $1}' /proc/loadavg 2>/dev/null)")
load_5=$(num_or_zero "$(awk '{print $2}' /proc/loadavg 2>/dev/null)")
load_15=$(num_or_zero "$(awk '{print $3}' /proc/loadavg 2>/dev/null)")

# Memória
mem_total=$(num_or_zero "$(free -m | awk '/Mem:/{print $2}')")
mem_used=$(num_or_zero "$(free -m | awk '/Mem:/{print $3}')")
mem_free=$(num_or_zero "$(free -m | awk '/Mem:/{print $4}')")
mem_pct=$(num_or_zero "$(free | awk '/Mem:/{if ($2>0) printf "%.1f", $3/$2*100; else print "0"}')")
swap_total=$(num_or_zero "$(free -m | awk '/Swap:/{print $2}')")
swap_used=$(num_or_zero "$(free -m | awk '/Swap:/{print $3}')")

# Disco (-P evita quebra de linha em dispositivos LVM/mapper longos)
disk_info=$(df -Ph / | tail -1)
disk_total=$(echo "$disk_info" | awk '{print $2}')
disk_used=$(echo "$disk_info" | awk '{print $3}')
disk_avail=$(echo "$disk_info" | awk '{print $4}')
disk_pct=$(num_or_zero "$(echo "$disk_info" | awk '{print $5}' | tr -d '%')")
disk_inode_info=$(df -Pi / | tail -1)
disk_inode_total=$(echo "$disk_inode_info" | awk '{print $2}')
disk_inode_used=$(echo "$disk_inode_info" | awk '{print $3}')
disk_inode_pct=$(num_or_zero "$(echo "$disk_inode_info" | awk '{print $5}' | tr -d '%')")

# Rede - todas as interfaces
net_default=$(ip route show default 2>/dev/null | awk '{print $5}' | head -1)
net_json="["
first_iface=1

for iface_path in /sys/class/net/*; do
    [ -e "$iface_path" ] || continue
    iface=$(basename "$iface_path")
    [ "$iface" = "lo" ] && continue

    operstate="down"
    [ -f "$iface_path/operstate" ] && operstate=$(cat "$iface_path/operstate" 2>/dev/null)

    speed="N/A"
    [ -f "$iface_path/speed" ] && speed=$(cat "$iface_path/speed" 2>/dev/null)
    [ -z "$speed" ] || [ "$speed" = "-1" ] && speed="N/A"

    mac="N/A"
    [ -f "$iface_path/address" ] && mac=$(cat "$iface_path/address" 2>/dev/null)

    ip_addr=$(ip -4 addr show "$iface" 2>/dev/null | awk '/inet /{print $2}' | head -1)
    [ -z "$ip_addr" ] && ip_addr="N/A"

    rx_bytes=0; rx_packets=0; tx_bytes=0; tx_packets=0; rx_err=0; tx_err=0; rx_drop=0; tx_drop=0
    [ -f "$iface_path/statistics/rx_bytes" ] && rx_bytes=$(num_or_zero "$(cat "$iface_path/statistics/rx_bytes" 2>/dev/null)")
    [ -f "$iface_path/statistics/rx_packets" ] && rx_packets=$(num_or_zero "$(cat "$iface_path/statistics/rx_packets" 2>/dev/null)")
    [ -f "$iface_path/statistics/tx_bytes" ] && tx_bytes=$(num_or_zero "$(cat "$iface_path/statistics/tx_bytes" 2>/dev/null)")
    [ -f "$iface_path/statistics/tx_packets" ] && tx_packets=$(num_or_zero "$(cat "$iface_path/statistics/tx_packets" 2>/dev/null)")
    [ -f "$iface_path/statistics/rx_errors" ] && rx_err=$(num_or_zero "$(cat "$iface_path/statistics/rx_errors" 2>/dev/null)")
    [ -f "$iface_path/statistics/tx_errors" ] && tx_err=$(num_or_zero "$(cat "$iface_path/statistics/tx_errors" 2>/dev/null)")
    [ -f "$iface_path/statistics/rx_dropped" ] && rx_drop=$(num_or_zero "$(cat "$iface_path/statistics/rx_dropped" 2>/dev/null)")
    [ -f "$iface_path/statistics/tx_dropped" ] && tx_drop=$(num_or_zero "$(cat "$iface_path/statistics/tx_dropped" 2>/dev/null)")

    is_default="false"
    [ "$iface" = "$net_default" ] && is_default="true"

    [ $first_iface -eq 0 ] && net_json+=","
    first_iface=0

    net_json+="{\"name\":\"$(json_esc "$iface")\",\"ip\":\"$(json_esc "$ip_addr")\",\"mac\":\"$(json_esc "$mac")\",\"state\":\"$(json_esc "$operstate")\",\"speed\":\"$(json_esc "$speed")\",\"default\":$is_default,\"rx_bytes\":$rx_bytes,\"rx_packets\":$rx_packets,\"rx_errors\":$rx_err,\"rx_drop\":$rx_drop,\"tx_bytes\":$tx_bytes,\"tx_packets\":$tx_packets,\"tx_errors\":$tx_err,\"tx_drop\":$tx_drop}"
done

net_json+="]"

# Sistema
hostname=$(hostname)
kernel=$(uname -r)
uptime=$(uptime -p 2>/dev/null || uptime | sed 's/.*up/up/')
os=$(grep -m1 '^PRETTY_NAME=' /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d '"')
date_now=$(date '+%Y-%m-%d %H:%M:%S')

# Top 5 processos por CPU
top_cpu=$(ps aux --sort=-%cpu | head -6 | tail -5 | awk '{gsub(/\\/, "\\\\", $11); gsub(/"/, "\\\"", $11); printf "{\"pid\":%s,\"cpu\":%s,\"mem\":%s,\"name\":\"%s\"},", $2, $3, $4, $11}')
top_cpu="[${top_cpu%,}]"

# Top 5 processos por MEM
top_mem=$(ps aux --sort=-%mem | head -6 | tail -5 | awk '{gsub(/\\/, "\\\\", $11); gsub(/"/, "\\\"", $11); printf "{\"pid\":%s,\"cpu\":%s,\"mem\":%s,\"name\":\"%s\"},", $2, $3, $4, $11}')
top_mem="[${top_mem%,}]"

cat <<EOF
{
  "hostname": "$(json_esc "$hostname")",
  "kernel": "$(json_esc "$kernel")",
  "uptime": "$(json_esc "$uptime")",
  "os": "$(json_esc "$os")",
  "date": "$(json_esc "$date_now")",
  "cpu": {
    "model": "$(json_esc "$cpu_model")",
    "cores": $cpu_cores,
    "usage": $cpu_usage,
    "load1": $load_1,
    "load5": $load_5,
    "load15": $load_15
  },
  "memory": {
    "total": $mem_total,
    "used": $mem_used,
    "free": $mem_free,
    "percent": $mem_pct,
    "swap_total": $swap_total,
    "swap_used": $swap_used
  },
  "disk": {
    "total": "$(json_esc "$disk_total")",
    "used": "$(json_esc "$disk_used")",
    "available": "$(json_esc "$disk_avail")",
    "percent": $disk_pct,
    "inode_total": "$(json_esc "$disk_inode_total")",
    "inode_used": "$(json_esc "$disk_inode_used")",
    "inode_percent": $disk_inode_pct
  },
  "network": $net_json,
  "top_cpu": $top_cpu,
  "top_mem": $top_mem
}
EOF
