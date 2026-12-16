#!/bin/sh
# Nginx entrypoint script that substitutes environment variables in the config

# Self-signed TLS cert for the :443 listener (offline/service-worker needs a
# secure context). Generated once into the bind-mounted ./nginx/certs dir and
# reused on every restart; delete the files to force a regeneration.
SSL_DIR=/etc/nginx/ssl
if [ ! -f "$SSL_DIR/selfsigned.crt" ] || [ ! -f "$SSL_DIR/selfsigned.key" ]; then
    HOST=$(printf '%s' "$URL" | sed -E 's|^[a-zA-Z]+://||; s|:.*$||')
    HOST=${HOST:-localhost}
    SAN="DNS:$HOST"
    case "$HOST" in *[!0-9.]*|"") ;; *) SAN="$SAN,IP:$HOST" ;; esac
    mkdir -p "$SSL_DIR"
    # CA:TRUE so devices can install it as a trusted root (Chrome blocks
    # service-worker registration on cert-error origins, so the offline app
    # needs the cert trusted, not just accepted once).
    openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
        -subj "/CN=$HOST" -addext "subjectAltName=$SAN" \
        -addext "basicConstraints=critical,CA:TRUE" \
        -addext "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign" \
        -keyout "$SSL_DIR/selfsigned.key" -out "$SSL_DIR/selfsigned.crt"
fi

# Substitute only the specific variables we need
envsubst '$URL $NGINX_PORT $FRONTEND_PORT $BACKEND_PORT $CORS_ORIGIN $FRONTEND_UPSTREAM $BACKEND_UPSTREAM $ADMIN_URL' < /etc/nginx/templates/nginx.conf.template > /etc/nginx/nginx.conf

# Start nginx
exec nginx -g 'daemon off;'
