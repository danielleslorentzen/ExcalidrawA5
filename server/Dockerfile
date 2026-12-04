# syntax=docker/dockerfile:1
# PocketBase for the A5 notebooks, as in PocketBase's "going to production" docs
# (there's no official image). Keep PB_VERSION in step with scripts/pocketbase.mjs.
FROM alpine:3.22
ARG PB_VERSION=0.43.0
RUN apk add --no-cache unzip ca-certificates
# The checksum is the linux_amd64 one pinned in scripts/pocketbase.mjs.
ADD --checksum=sha256:ee919171755ee3fadec1dbf127010263157b6390fb4b1158902a5b1d8a816156 \
    https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_amd64.zip /tmp/pb.zip
RUN unzip /tmp/pb.zip -d /pb/ && rm /tmp/pb.zip
EXPOSE 8080
CMD ["/pb/pocketbase", "serve", "--http=0.0.0.0:8080"]
