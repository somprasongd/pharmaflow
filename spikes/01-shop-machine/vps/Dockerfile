# Build the program first: node build.mjs
# This image has pg_dump and pg_restore of the same version as the database.
ARG PG_VERSION=19
FROM postgres:${PG_VERSION}-alpine
RUN adduser -D -u 10001 app && mkdir -p /data && chown app /data
COPY dist/pharmaflow-linux-amd64 /app/pharmaflow
USER app
VOLUME /data
EXPOSE 8480
HEALTHCHECK --interval=10s --start-period=30s CMD wget -qO- http://127.0.0.1:8480/api/health >/dev/null || exit 1
ENTRYPOINT ["/app/pharmaflow", "serve", "--data", "/data"]
