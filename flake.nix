{
  description = "tele — Telegram Desktop fork (prebuilt release)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};

      mkTele = pkgs.lib.makeOverridable (
        {
          version ? "v7.5.1-tele.32",
          hash ? "sha256-7m2gAtBKMMB57RFWD1eM2HAjhTX8irmqKiO9LeycjX0=",
        }:
        let
          runtimeLibs = with pkgs; [
            alsa-lib
            dbus
            fontconfig
            freetype
            gdk-pixbuf
            glib
            gtk3
            libGL
            libdrm
            libglvnd
            libnotify
            libpulseaudio
            libsecret
            libxkbcommon
            openssl
            pipewire
            stdenv.cc.cc.lib
            systemdLibs
            vulkan-loader
            wayland
            libice
            libsm
            libx11
            libxcomposite
            libxdamage
            libxext
            libxfixes
            libxi
            libxrandr
            libxrender
            libxtst
            libxcb
            libxcb-cursor
            libxcb-image
            libxcb-keysyms
            libxcb-render-util
            libxcb-wm
            zlib
            zstd
          ];

          desktopItem = pkgs.makeDesktopItem {
            name = "dev.starkow.tele";
            desktopName = "tele";
            comment = "New era of messaging";
            exec = "tele -- %u";
            icon = "dev.starkow.tele";
            terminal = false;
            type = "Application";
            categories = [
              "Chat"
              "Network"
              "InstantMessaging"
              "Qt"
            ];
            mimeTypes = [
              "x-scheme-handler/tg"
              "x-scheme-handler/tonsite"
              "x-scheme-handler/ton"
            ];
            startupWMClass = "tele";
            extraConfig = {
              X-GNOME-SingleWindow = "true";
            };
          };
        in
        pkgs.stdenv.mkDerivation {
          pname = "tele";
          inherit version;

          src = pkgs.fetchurl {
            url = "https://github.com/gettele/desktop/releases/download/${version}/tele-${version}-linux64.zip";
            inherit hash;
          };

          nativeBuildInputs = with pkgs; [
            autoPatchelfHook
            copyDesktopItems
            makeWrapper
            unzip
          ];

          buildInputs = with pkgs; [
            alsa-lib
            cairo
            dbus
            fontconfig
            freetype
            glib
            libpulseaudio
            pango
            pipewire
            stdenv.cc.cc.lib
          ];

          desktopItems = [ desktopItem ];

          unpackPhase = ''
            runHook preUnpack
            unzip -q "$src"
            runHook postUnpack
          '';

          installPhase = ''
            runHook preInstall

            mkdir -p "$out/libexec/tele/TelegramHelpers" "$out/bin"
            install -m755 tele "$out/libexec/tele/tele"
            install -m755 TelegramHelpers/TelegramWidgetHelper "$out/libexec/tele/TelegramHelpers/TelegramWidgetHelper"

            makeWrapper "$out/libexec/tele/tele" "$out/bin/tele" \
              --add-flags "-noteleupdate" \
              --prefix LD_LIBRARY_PATH : "${pkgs.lib.makeLibraryPath runtimeLibs}" \
              --suffix PATH : "${pkgs.lib.makeBinPath [ pkgs.xdg-utils ]}"

            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Telegram Desktop fork with extra features";
            homepage = "https://github.com/gettele/desktop";
            license = licenses.gpl3Plus;
            platforms = [ "x86_64-linux" ];
            mainProgram = "tele";
          };
        }
      );
    in
    {
      packages.${system} = {
        tele = mkTele { };
        default = self.packages.${system}.tele;
      };

      apps.${system} = {
        tele = {
          type = "app";
          program = "${self.packages.${system}.tele}/bin/tele";
          meta.description = "Run tele";
        };
        default = self.apps.${system}.tele;
      };

      overlays.default = final: prev: {
        tele = self.packages.${prev.stdenv.hostPlatform.system}.tele;
      };
    };
}
