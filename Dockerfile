FROM eclipse-temurin:17-jre@sha256:7b3f930567d8ba7b2abb76dda6a57a4ee8d626e561358e59913dd10a86284acf
# Take the current security fixes at build time; pinned package versions disappear from the archive.
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* && rm -f /usr/bin/pebble
WORKDIR /app
COPY target/payrail-*.jar app.jar
USER 65532
ENTRYPOINT ["java","-jar","/app/app.jar"]
