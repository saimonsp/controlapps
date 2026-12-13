#!/bin/bash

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
cpu_cores=$(nproc)
cpu_threads=$(grep -c ^processor /proc/cpuinfo)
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

# Rede PCI
net_pci=$(lspci 2>/dev/null | grep -i "ethernet\|network\|wireless\|wifi" | sed 's/^[^:]*: //')

# USB
usb_controllers=$(lspci 2>/dev/null | grep -i "usb" | wc -l)

# Armazenamento
storage=$(lsblk -d -o NAME,SIZE,TYPE,MODEL 2>/dev/null | grep "disk" | awk '{printf "{\"name\":\"%s\",\"size\":\"%s\",\"model\":\"%s\"},", $1, $2, $4}')
storage="[${storage%,}]"
[ "$storage" = "[]" ] && storage="[]"

# Memória RAM detalhada
mem_total=$(free -m | awk '/Mem:/{print $2}')
mem_dimms=$(dmidecode -t memory 2>/dev/null | grep -c "Size:" 2>/dev/null)
[ -z "$mem_dimms" ] && mem_dimms=0
mem_speed=$(dmidecode -t memory 2>/dev/null | grep -m1 "Speed:" | awk '{print $2, $3}')
mem_type=$(dmidecode -t memory 2>/dev/null | grep -m1 "Type:" | awk '{print $2}')
[ -z "$mem_speed" ] && mem_speed="N/A"
[ -z "$mem_type" ] && mem_type="N/A"

# Bateria
bat_capacity=$(cat /sys/class/power_supply/BAT*/energy_now 2>/dev/null | head -1)
bat_full=$(cat /sys/class/power_supply/BAT*/energy_full 2>/dev/null | head -1)
bat_status=$(cat /sys/class/power_supply/BAT*/status 2>/dev/null | head -1)
bat_pct="N/A"
bat_time="N/A"
if [ -n "$bat_capacity" ] && [ -n "$bat_full" ] && [ "$bat_full" != "0" ]; then
    bat_pct=$(echo "scale=1; $bat_capacity * 100 / $bat_full" | bc 2>/dev/null || echo "N/A")
fi
[ -z "$bat_status" ] && bat_status="N/A"

# Temperatura
temp_core=$(sensors 2>/dev/null | grep -m1 'Core 0' | awk '{print $3}')
temp_cpu=$(sensors 2>/dev/null | grep -m1 'Tctl\|Tdie\|temp1' | awk '{print $2}')
[ -z "$temp_core" ] && temp_core="N/A"
[ -z "$temp_cpu" ] && temp_cpu="N/A"

# Ventoinhas
fans=$(sensors 2>/dev/null | grep -c "fan")

cat <<EOF
{
  "system": {
    "vendor": "$sys_vendor",
    "product": "$product_name",
    "family": "$product_family",
    "serial": "$product_serial",
    "chassis": "$chassis_type"
  },
  "bios": {
    "vendor": "$bios_vendor",
    "version": "$bios_version",
    "date": "$bios_date"
  },
  "board": {
    "vendor": "$board_vendor",
    "name": "$board_name",
    "version": "$board_version",
    "serial": "$board_serial"
  },
  "cpu": {
    "vendor": "$cpu_vendor",
    "model": "$cpu_model",
    "arch": "$cpu_arch",
    "mhz": "$cpu_mhz",
    "cache": "$cpu_cache",
    "cores": $cpu_cores,
    "threads": $cpu_threads,
    "flags": "$cpu_flags"
  },
  "chipset": "$chipset",
  "gpu": "$gpu",
  "gpu2": "$gpu2",
  "audio": "$audio",
  "net_pci": ["$(echo "$net_pci" | sed ':a;N;$!ba;s/\n/","/g')"],
  "usb_controllers": $usb_controllers,
  "storage": $storage,
  "memory": {
    "total_mb": $mem_total,
    "dimms": $mem_dimms,
    "speed": "$mem_speed",
    "type": "$mem_type"
  },
  "battery": {
    "status": "$bat_status",
    "percent": "$bat_pct"
  },
  "thermal": {
    "core": "$temp_core",
    "cpu": "$temp_cpu",
    "fans": $fans
  }
}
EOF
