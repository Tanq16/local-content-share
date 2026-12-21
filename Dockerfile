FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine AS builder

WORKDIR /app

RUN apk add --no-cache git curl make libstdc++

COPY go.mod go.sum ./
RUN go mod download

COPY . .

ARG TARGETOS TARGETARCH VERSION=dev-build

RUN make assets && \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build \
      -ldflags="-s -w -X 'main.Version=${VERSION}'" \
      -o /app/local-content-share .

FROM alpine:3.25.0

RUN apk add --no-cache ca-certificates tzdata

WORKDIR /app
COPY --from=builder /app/local-content-share .

ENV HOME=/data
VOLUME ["/config", "/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:8080/api/health || exit 1

ENTRYPOINT ["./local-content-share"]
CMD ["-config", "/config", "-data", "/data", "-listen", "0.0.0.0:8080"]
