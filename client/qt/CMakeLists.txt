# hx-webx-client: the tray client of hx-webxd; see .agents/notes/implemented/feature/2027-01-02-qt-tray-client.md
cmake_minimum_required(VERSION 3.21)
project(hx-webx-client VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_AUTOMOC ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE RelWithDebInfo)
endif()

# Qt 6.8 is the floor: QNetworkRequest::FullLocalServerNameAttribute (HTTP over the daemon's Unix socket) is 6.8
find_package(Qt6 6.8 REQUIRED COMPONENTS Core Gui Widgets Network Qml Quick QuickControls2)
qt_standard_project_setup(REQUIRES 6.8)

# HX-UI-Qt: every component on screen comes from it, pinned by tag
# Local development against a checkout: -DFETCHCONTENT_SOURCE_DIR_HXUIQT=/path/to/HX-UI-Qt
include(FetchContent)
FetchContent_Declare(HxUiQt
    GIT_REPOSITORY https://github.com/HengXin666/HX-UI-Qt.git
    GIT_TAG        v0.23.0
    GIT_SHALLOW    TRUE)
FetchContent_MakeAvailable(HxUiQt)

configure_file(src/app_version.h.in ${CMAKE_CURRENT_BINARY_DIR}/generated/hxwebx_version.h @ONLY)

# Everything without the QML engine: transport, SSE, parsing, tray state, settings. Tests link this
add_library(hxwebx_core STATIC
    src/api/endpoint.cpp src/api/endpoint.h
    src/api/api_client.cpp src/api/api_client.h
    src/api/sse_parser.cpp src/api/sse_parser.h
    src/api/event_stream.cpp src/api/event_stream.h
    src/api/types.cpp src/api/types.h
    src/core/backoff.h
    src/core/tray_state.cpp src/core/tray_state.h
    src/core/app_settings.cpp src/core/app_settings.h
    src/core/autostart.cpp src/core/autostart.h
    src/core/backend.cpp src/core/backend_actions.cpp src/core/backend.h
)
target_include_directories(hxwebx_core PUBLIC src ${CMAKE_CURRENT_BINARY_DIR}/generated)
target_link_libraries(hxwebx_core PUBLIC Qt6::Core Qt6::Gui Qt6::Network)
target_compile_options(hxwebx_core PRIVATE -Wall -Wextra)

qt_add_executable(hx-webx-client
    src/main.cpp
    src/app/single_instance.cpp src/app/single_instance.h
    src/app/screenshot.cpp src/app/screenshot.h
    src/tray/tray_controller.cpp src/tray/tray_controller.h
    src/tray/tray_icon.cpp src/tray/tray_icon.h
)
target_compile_options(hx-webx-client PRIVATE -Wall -Wextra)

file(GLOB HXWEBX_QML CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/qml/*.qml)
list(SORT HXWEBX_QML)
foreach(f ${HXWEBX_QML})
    get_filename_component(n ${f} NAME)
    set_source_files_properties(${f} PROPERTIES QT_RESOURCE_ALIAS ${n})
endforeach()
qt_add_qml_module(hx-webx-client
    URI HxWebx
    VERSION 1.0
    QML_FILES ${HXWEBX_QML}
)
target_link_libraries(hx-webx-client PRIVATE hxwebx_core Qt6::Widgets Qt6::Qml Qt6::Quick Qt6::QuickControls2)
hxui_link(hx-webx-client)

set(HXWEBX_ICON_SIZES 16 22 24 32 48 64 128 256 512)
set(HXWEBX_ICON_FILES)
foreach(size ${HXWEBX_ICON_SIZES})
    list(APPEND HXWEBX_ICON_FILES assets/icons/hx-webx-${size}.png)
    install(FILES assets/icons/hx-webx-${size}.png
        DESTINATION share/icons/hicolor/${size}x${size}/apps RENAME hx-webx.png)
endforeach()
qt_add_resources(hx-webx-client "app_icons" PREFIX "/icons" BASE assets/icons FILES ${HXWEBX_ICON_FILES})

install(TARGETS hx-webx-client RUNTIME DESTINATION bin)
install(FILES packaging/hx-webx-client.desktop DESTINATION share/applications)

option(HXWEBX_TESTS "build unit tests (ctest)" ON)
if(HXWEBX_TESTS)
    find_package(Qt6 6.8 REQUIRED COMPONENTS Test)
    enable_testing()
    foreach(t api_parse sse_parser tray_state endpoint backend_live)
        add_executable(test_${t} tests/test_${t}.cpp)
        target_link_libraries(test_${t} PRIVATE hxwebx_core Qt6::Test)
        target_compile_definitions(test_${t} PRIVATE HXWEBX_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures")
        add_test(NAME ${t} COMMAND test_${t})
        set_tests_properties(${t} PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
endif()
