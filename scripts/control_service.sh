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

ACTION="$1"
SERVICE="$2"
SCOPE="${3:-system}"

if [ -z "$ACTION" ] || [ -z "$SERVICE" ]; then
    echo '{"success":false,"message":"Ação e serviço são obrigatórios"}'
    exit 1
fi

if [[ "$SERVICE" == -* ]]; then
    echo '{"success":false,"message":"Nome de serviço inválido"}'
    exit 1
fi

case "$ACTION" in
    start|stop|restart)
        if [ "$SCOPE" = "user" ]; then
            output=$(systemctl --user "$ACTION" -- "$SERVICE" 2>&1)
        else
            output=$(sudo -n systemctl "$ACTION" -- "$SERVICE" 2>&1)
        fi
        if [ $? -eq 0 ]; then
            printf '{"success":true,"message":"Serviço %s %s com sucesso"}\n' "$(json_esc "$SERVICE")" "$ACTION"
        else
            if [[ "$SCOPE" != "user" ]] && echo "$output" | grep -qiE 'password|askpass|tty'; then
                output="Sem permissão (requer sudo no terminal: sudo systemctl $ACTION $SERVICE)"
            fi
            printf '{"success":false,"message":"%s"}\n' "$(json_esc "$output")"
        fi
        ;;
    *)
        echo '{"success":false,"message":"Ação inválida"}'
        ;;
esac
