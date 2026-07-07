# Use Node.js 20 Alpine as base image for building
FROM node:20-alpine AS builder

# Accept build arguments for Vite environment variables and version tracking
ARG VITE_API_URL
ARG VITE_HOST
ARG VITE_PORT
ARG APP_VERSION=dev

# Set environment variables for Vite build
ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_HOST=${VITE_HOST}
ENV VITE_PORT=${VITE_PORT}
ENV VITE_APP_VERSION=${APP_VERSION}

# Set working directory
WORKDIR /app

# Copy package files
COPY frontend/package*.json ./

# Install dependencies
RUN npm install

# Create directory structure to mirror project root
RUN mkdir -p frontend

# Copy frontend source code to frontend directory first
COPY frontend/ ./frontend/

# Copy shared directory to /app/shared so the frontend's @shared alias
# (resolve(__dirname, '../shared') from /app/frontend) resolves to it.
COPY shared ./shared

# Build the application (WORKDIR avoids the 'RUN cd' anti-pattern)
WORKDIR /app/frontend
RUN npm run build

# Use nginx to serve the built application
FROM nginx:alpine

# Accept build args for version tracking
ARG APP_VERSION=dev
ARG BUILD_DATE=unknown

# Set labels for version tracking
LABEL app.name="assopos-frontend" \
      app.version="${APP_VERSION}" \
      app.build.date="${BUILD_DATE}" \
      org.opencontainers.image.title="AssoPOS Frontend" \
      org.opencontainers.image.version="${APP_VERSION}"

# Copy built application from builder stage
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

# Copy custom nginx configuration
COPY frontend/nginx.conf /etc/nginx/nginx.conf

# Run nginx as non-root user. Port 3000 is unprivileged so the default
# nginx user can bind it. Ensure runtime-writable paths are nginx-owned.
RUN chown -R nginx:nginx /var/cache/nginx /usr/share/nginx/html /var/log/nginx && \
    mkdir -p /var/run/nginx && chown -R nginx:nginx /var/run/nginx && \
    touch /var/run/nginx.pid && chown nginx:nginx /var/run/nginx.pid
USER nginx

# Expose port
EXPOSE 3000

# Container-level liveness probe
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:3000/ || exit 1

# Start nginx
CMD ["nginx", "-g", "daemon off;"]