# Build stage
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src
COPY ["src/WorkPulse.Server/WorkPulse.Server.csproj", "src/WorkPulse.Server/"]
RUN dotnet restore "src/WorkPulse.Server/WorkPulse.Server.csproj"
COPY . .
WORKDIR "/src/src/WorkPulse.Server"
RUN dotnet build "WorkPulse.Server.csproj" -c Release -o /app/build

# Publish stage
FROM build AS publish
RUN dotnet publish "WorkPulse.Server.csproj" -c Release -o /app/publish

# Runtime stage
FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS runtime
WORKDIR /app
EXPOSE 8080

# User non-root
RUN groupadd -r workpulse && useradd -r -g workpulse workpulse
# /app harus bisa ditulis user workpulse: TokenStore menulis tokens.json
# secara atomik lewat file sementara di direktori yang sama (Fase 3.2);
# tanpa ini issue/rotate/revoke 500 UnauthorizedAccessException (/app
# root-owned). /app adalah image layer (ephemeral) — hanya tokens.json
# yang di-mount yang bertahan.
RUN chown workpulse:workpulse /app
USER workpulse

# --chown: file publish (termasuk wwwroot) harus bisa dibaca user workpulse;
# tanpa ini file statis 640 root:root tidak terbaca -> HTTP 500 (24 Des 2026).
COPY --from=publish --chown=workpulse:workpulse /app/publish .
ENV ASPNETCORE_URLS=http://+:8080
ENV WORKPULSE_DATA_ROOT=/data
VOLUME /data

ENTRYPOINT ["dotnet", "WorkPulse.Server.dll"]