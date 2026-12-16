FROM nginx:alpine
# openssl CLI is not in the stock image; the entrypoint generates the
# self-signed TLS cert with it (see nginx/docker-entrypoint.sh).
RUN apk add --no-cache openssl
