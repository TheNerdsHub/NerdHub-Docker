FROM node:26-alpine AS web
WORKDIR /src
COPY --from=frontend package.json package-lock.json ./
RUN npm ci
COPY --from=frontend src ./src
COPY --from=frontend public ./public
COPY --from=frontend vite.config.ts tsconfig.json ./
ARG VERSION
ENV VITE_VERSION=$VERSION
RUN npm run check && npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
ARG TARGETARCH
COPY --from=backend NerdHub-Backend.csproj ./
RUN dotnet restore NerdHub-Backend.csproj -a "$TARGETARCH" -p:SelfContained=false -p:UseAppHost=false
COPY --from=backend Program.cs appsettings.json ./
COPY --from=backend Authentication ./Authentication
COPY --from=backend Controllers ./Controllers
COPY --from=backend Models ./Models
COPY --from=backend Services ./Services
COPY --from=web /src/build ./wwwroot
RUN dotnet publish NerdHub-Backend.csproj -a "$TARGETARCH" --no-self-contained -p:UseAppHost=false -c Release -o /publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
ARG VERSION
ENV VERSION=$VERSION
COPY --from=build /publish ./
RUN mkdir /app/keys && chown "$APP_UID" /app/keys
USER $APP_UID
EXPOSE 8080
ENTRYPOINT ["dotnet", "NerdHub-Backend.dll"]
