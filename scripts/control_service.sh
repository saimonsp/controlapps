#!/bin/bash
ACTION="$1"
SERVICE="$2"
SCOPE="${3:-system}"

if [ -z "$ACTION" ] || [ -z "$SERVICE" ]; then
    echo '{"success":false,"message":"Ação e serviço são obrigatórios"}'
    exit 1
fi

case "$ACTION" in
    start|stop|restart)
        if [ "$SCOPE" = "user" ]; then
            output=$(systemctl --user "$ACTION" "$SERVICE" 2>&1)
        else
            output=$(sudo systemctl "$ACTION" "$SERVICE" 2>&1)
        fi
        if [ $? -eq 0 ]; then
            echo "{\"success\":true,\"message\":\"Serviço $SERVICE $ACTION com sucesso\"}"
        else
            echo "{\"success\":false,\"message\":\"$output\"}"
        fi
        ;;
    *)
        echo '{"success":false,"message":"Ação inválida"}'
        ;;
esac
