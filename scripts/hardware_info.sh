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
    if [[ "$1" =~ ^[0-9]+$ ]]; then
        printf '%s' "$1"
    else
        printf '0'
    fi
}

# Sistema / BIOS
bios_vendor=$(cat /sys/class/dmi/id/bios_vendor 2>/dev/null || echo "N/A")
bios_version=$(cat /sys/class/dmi/id/bios_version 2>/dev/null || echo "N/A")
bios_date=$(cat /sys/class/dmi/id/bios_date 2>/dev/null || echo "N/A")

# Board / Placa-mãe
board_vendor=$(cat /sys/class/dmi/id/board_vendor 2>/dev/null || echo "N/A")
board_name=$(cat /sys/class/dmi/id/board_name 2>/dev/null || echo "N/A")
board_version=$(cat /sys/class/dmi/id/board_version 2>/dev/null || echo "N/A")
board_serial=$(cat /sys/class/dmi/id/board_serial 2>/dev/null || echo "N/A")

# Sistema
sys_vendor=$(cat /sys/class/dmi/id/sys_vendor 2>/dev/null || echo "N/A")
product_name=$(cat /sys/class/dmi/id/product_name 2>/dev/null || echo "N/A")
product_family=$(cat /sys/class/dmi/id/product_family 2>/dev/null || echo "N/A")
product_serial=$(cat /sys/class/dmi/id/product_serial 2>/dev/null || echo "N/A")
chassis_type=$(cat /sys/class/dmi/id/chassis_type 2>/dev/null || echo "N/A")

# CPU detalhado
cpu_model=$(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs)
cpu_vendor=$(grep -m1 'vendor_id' /proc/cpuinfo | cut -d: -f2 | xargs)
cpu_mhz=$(grep -m1 'cpu MHz' /proc/cpuinfo | cut -d: -f2 | xargs)
cpu_cache=$(grep -m1 'cache size' /proc/cpuinfo | cut -d: -f2 | xargs)
cpu_cores=$(num_or_zero "$(nproc 2>/dev/null)")
cpu_threads=$(num_or_zero "$(grep -c ^processor /proc/cpuinfo 2>/dev/null)")
cpu_flags=$(grep -m1 'flags' /proc/cpuinfo | cut -d: -f2 | xargs)
cpu_arch=$(uname -m)

# Chipset
chipset=$(lspci 2>/dev/null | grep -i "chipset\|host bridge" | head -1 | sed 's/^[^:]*: //')
[ -z "$chipset" ] && chipset=$(lspci 2>/dev/null | grep -i "Host bridge" | head -1 | sed 's/^[^:]*: //')

# GPU
gpu=$(lspci 2>/dev/null | grep -i "vga\|3d\|display" | head -1 | sed 's/^[^:]*: //')
gpu2=$(lspci 2>/dev/null | grep -i "vga\|3d\|display" | tail -1 | sed 's/^[^:]*: //')
[ "$gpu" = "$gpu2" ] && gpu2=""

# Áudio
audio=$(lspci 2>/dev/null | grep -i "audio" | head -1 | sed 's/^[^:]*: //')

# Rede PCI (array JSON válido, vazio quando sem interfaces PCI)
net_pci_json="["
first_net=1
while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$first_net" -eq 0 ] && net_pci_json+=","
    first_net=0
    net_pci_json+="\"$(json_esc "$line")\""
done < <(lspci 2>/dev/null | grep -i "ethernet\|network\|wireless\|wifi" | sed 's/^[^:]*: //')
net_pci_json+="]"

# USB
usb_controllers=$(num_or_zero "$(lspci 2>/dev/null | grep -ic "usb")")

# Armazenamento (preserva espaços no campo MODEL)
storage=$(lsblk -d -n -o NAME,SIZE,TYPE,MODEL 2>/dev/null | awk '$3=="disk" {
    name=$1; size=$2; model="";
    for (i=4; i<=NF; i++) model = model (i>4 ? " " : "") $i;
    if (model == "") model = "N/A";
    gsub(/\\/, "\\\\", model); gsub(/"/, "\\\"", model);
    gsub(/\\/, "\\\\", name); gsub(/"/, "\\\"", name);
    printf "{\"name\":\"%s\",\"size\":\"%s\",\"model\":\"%s\"},", name, size, model;
}')
storage="[${storage%,}]"

# Memória RAM detalhada
mem_total=$(num_or_zero "$(free -m | awk '/Mem:/{print $2}')")
mem_dimms=$(num_or_zero "$(dmidecode -t memory 2>/dev/null | grep -c "Size:" 2>/dev/null)")
mem_speed=$(dmidecode -t memory 2>/dev/null | grep -m1 "Speed:" | awk '{print $2, $3}')
mem_type=$(dmidecode -t memory 2>/dev/null | grep -m1 "Type:" | awk '{print $2}')
[ -z "$mem_speed" ] && mem_speed="N/A"
[ -z "$mem_type" ] && mem_type="N/A"

# Bateria (sem dependência de bc)
bat_capacity=$(cat /sys/class/power_supply/BAT*/energy_now 2>/dev/null | head -1)
bat_full=$(cat /sys/class/power_supply/BAT*/energy_full 2>/dev/null | head -1)
bat_status=$(cat /sys/class/power_supply/BAT*/status 2>/dev/null | head -1)
bat_pct="N/A"
if [[ "$bat_capacity" =~ ^[0-9]+$ ]] && [[ "$bat_full" =~ ^[0-9]+$ ]] && [ "$bat_full" -gt 0 ]; then
    bat_pct=$(awk -v c="$bat_capacity" -v f="$bat_full" 'BEGIN { printf "%.1f", (c * 100) / f }')
fi
[ -z "$bat_status" ] && bat_status="N/A"

# Temperatura
temp_core=$(sensors 2>/dev/null | grep -m1 'Core 0' | awk '{print $3}')
temp_cpu=$(sensors 2>/dev/null | grep -m1 'Tctl\|Tdie\|temp1' | awk '{print $2}')
[ -z "$temp_core" ] && temp_core="N/A"
[ -z "$temp_cpu" ] && temp_cpu="N/A"

# Ventoinhas
fans=$(num_or_zero "$(sensors 2>/dev/null | grep -c "fan")")

cat <<EOF
{
  "system": {
    "vendor": "$(json_esc "$sys_vendor")",
    "product": "$(json_esc "$product_name")",
    "family": "$(json_esc "$product_family")",
    "serial": "$(json_esc "$product_serial")",
    "chassis": "$(json_esc "$chassis_type")"
  },
  "bios": {
    "vendor": "$(json_esc "$bios_vendor")",
    "version": "$(json_esc "$bios_version")",
    "date": "$(json_esc "$bios_date")"
  },
  "board": {
    "vendor": "$(json_esc "$board_vendor")",
    "name": "$(json_esc "$board_name")",
    "version": "$(json_esc "$board_version")",
    "serial": "$(json_esc "$board_serial")"
  },
  "cpu": {
    "vendor": "$(json_esc "$cpu_vendor")",
    "model": "$(json_esc "$cpu_model")",
    "arch": "$(json_esc "$cpu_arch")",
    "mhz": "$(json_esc "$cpu_mhz")",
    "cache": "$(json_esc "$cpu_cache")",
    "cores": $cpu_cores,
    "threads": $cpu_threads,
    "flags": "$(json_esc "$cpu_flags")"
  },
  "chipset": "$(json_esc "$chipset")",
  "gpu": "$(json_esc "$gpu")",
  "gpu2": "$(json_esc "$gpu2")",
  "audio": "$(json_esc "$audio")",
  "net_pci": $net_pci_json,
  "usb_controllers": $usb_controllers,
  "storage": $storage,
  "memory": {
    "total_mb": $mem_total,
    "dimms": $mem_dimms,
    "speed": "$(json_esc "$mem_speed")",
    "type": "$(json_esc "$mem_type")"
  },
  "battery": {
    "status": "$(json_esc "$bat_status")",
    "percent": "$(json_esc "$bat_pct")"
  },
  "thermal": {
    "core": "$(json_esc "$temp_core")",
    "cpu": "$(json_esc "$temp_cpu")",
    "fans": $fans
  }
}
EOF
