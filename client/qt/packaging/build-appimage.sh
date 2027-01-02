#!/usr/bin/env bash
# Builds dist/HX-Webx-<version>-<arch>.AppImage and dist/SHA256SUMS: the Qt client (Release), Qt deployed by
# linuxdeploy + linuxdeploy-plugin-qt, packed by appimagetool (both pinned in bundle.lock, sha256-checked).
# The daemon is not bundled: hx-webxd is installed and upgraded on its own (install.sh), the client only talks to it.
# CI runs it on ubuntu-24.04 x86_64 (.github/workflows/client.yml).
#
# Environment:
#   HXWEBX_APPIMAGE_ARCH   x86_64 (default, the released asset) or aarch64 (local experiments only)
#   HXWEBX_EXPECT_VERSION  fail unless project(VERSION) in client/qt/CMakeLists.txt equals this (CI: from the tag)
#   BUILD_DIR, DIST_DIR    default build/appimage and dist under the repo root
#   HXWEBX_APPIMAGE_TOOLS  cache dir for the downloaded tools (default $BUILD_DIR/tools)
#   QMAKE                  qmake of the Qt to deploy (default: qmake6 or qmake on PATH; $QT_ROOT_DIR/bin/qmake)
#   FETCHCONTENT_SOURCE_DIR_HXUIQT  build against a local HX-UI-Qt checkout instead of fetching the pinned tag
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "${HERE}/../../.." && pwd)"
QT_SRC="${ROOT}/client/qt"
# shellcheck source=SCRIPTDIR/bundle.lock
. "${HERE}/bundle.lock"

ARCH="${HXWEBX_APPIMAGE_ARCH:-x86_64}"
case "${ARCH}" in
    x86_64 | aarch64) ;;
    *) echo "unsupported HXWEBX_APPIMAGE_ARCH=${ARCH}" >&2; exit 2 ;;
esac
BUILD_DIR="${BUILD_DIR:-${ROOT}/build/appimage}"
DIST_DIR="${DIST_DIR:-${ROOT}/dist}"
TOOLS="${HXWEBX_APPIMAGE_TOOLS:-${BUILD_DIR}/tools}"
APPDIR="${BUILD_DIR}/AppDir"

log() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { echo "error: $*" >&2; exit 1; }

VERSION="$(sed -nE 's/^project\(hx-webx-client VERSION ([0-9]+\.[0-9]+\.[0-9]+[^ )]*).*/\1/p' "${QT_SRC}/CMakeLists.txt")"
[[ -n "${VERSION}" ]] || die "could not read project(VERSION) from client/qt/CMakeLists.txt"
if [[ -n "${HXWEBX_EXPECT_VERSION:-}" && "${HXWEBX_EXPECT_VERSION}" != "${VERSION}" ]]; then
    die "version mismatch: expected ${HXWEBX_EXPECT_VERSION}, client/qt/CMakeLists.txt says ${VERSION}"
fi
OUTPUT_NAME="HX-Webx-${VERSION}-${ARCH}.AppImage"

# fetch <url> <sha256> <dest>: download once into the tools cache, always verify
fetch() {
    local url="$1" sum="$2" dest="$3"
    if [[ ! -f "${dest}" ]] || ! echo "${sum}  ${dest}" | sha256sum -c --status; then
        log "download ${url}"
        curl --fail --silent --show-error --location --retry 3 --output "${dest}.tmp" "${url}"
        mv "${dest}.tmp" "${dest}"
    fi
    echo "${sum}  ${dest}" | sha256sum -c --quiet || die "sha256 mismatch for ${url}"
}

pick() { local name="$1_${ARCH}"; printf '%s' "${!name}"; }

find_qmake() {
    if [[ -n "${QMAKE:-}" ]]; then printf '%s' "${QMAKE}"; return; fi
    if [[ -n "${QT_ROOT_DIR:-}" && -x "${QT_ROOT_DIR}/bin/qmake" ]]; then printf '%s' "${QT_ROOT_DIR}/bin/qmake"; return; fi
    command -v qmake6 || command -v qmake || die "no qmake found; set QMAKE or QT_ROOT_DIR"
}

# linuxdeploy-plugin-qt deploys the wayland platform plugins but not the shell, graphics and decoration integrations
# they load at runtime; without xdg-shell Qt falls back to xcb on a Wayland session
deploy_wayland_integrations() {
    local plugdir="$1" qtlibs="$2" dir lib
    [[ -f "${APPDIR}/usr/plugins/platforms/libqwayland-egl.so" ]] || return 0
    for dir in wayland-shell-integration wayland-graphics-integration-client wayland-decoration-client; do
        [[ -d "${plugdir}/${dir}" ]] || continue
        mkdir -p "${APPDIR}/usr/plugins/${dir}"
        cp -L "${plugdir}/${dir}"/*.so "${APPDIR}/usr/plugins/${dir}/"
        patchelf --set-rpath '$ORIGIN/../../lib' "${APPDIR}/usr/plugins/${dir}"/*.so
    done
    for lib in libQt6WaylandEglClientHwIntegration.so.6 libQt6WlShellIntegration.so.6; do
        [[ -e "${qtlibs}/${lib}" && ! -e "${APPDIR}/usr/lib/${lib}" ]] || continue
        cp -L "${qtlibs}/${lib}" "${APPDIR}/usr/lib/"
        patchelf --set-rpath '$ORIGIN' "${APPDIR}/usr/lib/${lib}"
    done
    [[ -f "${APPDIR}/usr/plugins/wayland-shell-integration/libxdg-shell.so" ]] ||
        die "wayland platform deployed without the xdg-shell integration"
}

main() {
    mkdir -p "${BUILD_DIR}" "${DIST_DIR}" "${TOOLS}"
    rm -rf "${APPDIR}"

    log "linuxdeploy ${LINUXDEPLOY_VERSION}, plugin-qt ${LINUXDEPLOY_QT_VERSION}, appimagetool ${APPIMAGETOOL_VERSION}"
    local ld="${TOOLS}/linuxdeploy-${ARCH}.AppImage" ldqt="${TOOLS}/linuxdeploy-plugin-qt-${ARCH}.AppImage"
    local ait="${TOOLS}/appimagetool-${ARCH}.AppImage"
    fetch "https://github.com/linuxdeploy/linuxdeploy/releases/download/${LINUXDEPLOY_VERSION}/linuxdeploy-${ARCH}.AppImage" \
        "$(pick LINUXDEPLOY_SHA256)" "${ld}"
    fetch "https://github.com/linuxdeploy/linuxdeploy-plugin-qt/releases/download/${LINUXDEPLOY_QT_VERSION}/linuxdeploy-plugin-qt-${ARCH}.AppImage" \
        "$(pick LINUXDEPLOY_QT_SHA256)" "${ldqt}"
    fetch "https://github.com/AppImage/appimagetool/releases/download/${APPIMAGETOOL_VERSION}/appimagetool-${ARCH}.AppImage" \
        "$(pick APPIMAGETOOL_SHA256)" "${ait}"
    chmod +x "${ld}" "${ldqt}" "${ait}"

    log "Qt client ${VERSION} (Release)"
    local qmake qt_prefix plugdir qtlibs
    qmake="$(find_qmake)"
    qt_prefix="$("${qmake}" -query QT_INSTALL_PREFIX)"
    plugdir="$("${qmake}" -query QT_INSTALL_PLUGINS)"
    qtlibs="$("${qmake}" -query QT_INSTALL_LIBS)"
    cmake -S "${QT_SRC}" -B "${BUILD_DIR}/qt" -G Ninja -DCMAKE_BUILD_TYPE=Release -DHXWEBX_TESTS=OFF \
        -DCMAKE_INSTALL_PREFIX=/usr -DCMAKE_PREFIX_PATH="${qt_prefix}" \
        ${FETCHCONTENT_SOURCE_DIR_HXUIQT:+-DFETCHCONTENT_SOURCE_DIR_HXUIQT="${FETCHCONTENT_SOURCE_DIR_HXUIQT}"}
    cmake --build "${BUILD_DIR}/qt"
    DESTDIR="${APPDIR}" cmake --install "${BUILD_DIR}/qt"
    cp "${QT_SRC}/assets/icons/hx-webx-256.png" "${BUILD_DIR}/hx-webx.png"

    log "linuxdeploy (Qt plugins, QML from client/qt/qml and HX-UI-Qt)"
    local platforms="" p
    # xcb is always deployed; add wayland and offscreen (the CI smoke test) when this Qt has them
    for p in libqwayland-egl.so libqwayland-generic.so libqoffscreen.so; do
        [[ -f "${plugdir}/platforms/${p}" ]] && platforms="${platforms:+${platforms};}${p}"
    done
    (
        cd "${BUILD_DIR}"
        export APPIMAGE_EXTRACT_AND_RUN=1 ARCH VERSION QMAKE="${qmake}"
        # HX-UI-Qt is static, but its QML imports Qt modules (Shapes, Effects) the app's QML never names
        local hxui="${FETCHCONTENT_SOURCE_DIR_HXUIQT:-${BUILD_DIR}/qt/_deps/hxuiqt-src}"
        export QML_SOURCES_PATHS="${QT_SRC}/qml:${hxui}/src/qml"
        export EXTRA_PLATFORM_PLUGINS="${platforms}"
        export LD_LIBRARY_PATH="${qtlibs}${LD_LIBRARY_PATH:+:${LD_LIBRARY_PATH}}"
        export PATH="${TOOLS}:${PATH}"
        ln -sf "${ldqt}" "${TOOLS}/linuxdeploy-plugin-qt"
        "${ld}" --appdir "${APPDIR}" \
            --executable "${APPDIR}/usr/bin/hx-webx-client" \
            --desktop-file "${HERE}/hx-webx-client.desktop" \
            --icon-file "${BUILD_DIR}/hx-webx.png" \
            --custom-apprun "${HERE}/AppRun" \
            --plugin qt
    )
    deploy_wayland_integrations "${plugdir}" "${qtlibs}"
    # the AppImage icon (.DirIcon) is the 256 px one, not linuxdeploy's 64 px pick
    rm -f "${APPDIR}/hx-webx.png" "${APPDIR}/.DirIcon"
    cp "${BUILD_DIR}/hx-webx.png" "${APPDIR}/hx-webx.png"
    ln -s hx-webx.png "${APPDIR}/.DirIcon"
    log "appimagetool -> ${OUTPUT_NAME}"
    APPIMAGE_EXTRACT_AND_RUN=1 ARCH="${ARCH}" "${ait}" --no-appstream "${APPDIR}" "${BUILD_DIR}/${OUTPUT_NAME}"
    mv -f "${BUILD_DIR}/${OUTPUT_NAME}" "${DIST_DIR}/${OUTPUT_NAME}"
    (cd "${DIST_DIR}" && sha256sum "${OUTPUT_NAME}" > SHA256SUMS)
    log "done: ${DIST_DIR}/${OUTPUT_NAME}"
    cat "${DIST_DIR}/SHA256SUMS"
}

main "$@"
