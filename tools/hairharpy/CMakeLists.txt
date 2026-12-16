# hhcli: a headless command line front end to HairHarpy's geometry core (curves, walls, cocoons, crown, Convert to
# geometry, export, .hairmesh projects). Our code is only hhcli.cpp; the HairHarpy sources come from the author's
# repository, cloned by setup.sh into .upstream/ (not committed: the HairHarpy license allows building and using it, not
# redistributing it).
cmake_minimum_required(VERSION 3.24)
project(hhcli LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
include(FetchContent)

set(HH_SRC ${CMAKE_CURRENT_SOURCE_DIR}/.upstream/src CACHE PATH "HairHarpy's src folder")
if(NOT EXISTS ${HH_SRC}/scene/Scene.h)
  message(FATAL_ERROR "HairHarpy sources not found in ${HH_SRC}: run setup.sh first")
endif()

find_package(Qt6 6.7 REQUIRED COMPONENTS Core Gui)

FetchContent_Declare(ufbx GIT_REPOSITORY https://github.com/ufbx/ufbx.git GIT_TAG v0.21.5 GIT_SHALLOW TRUE SOURCE_SUBDIR none)
FetchContent_MakeAvailable(ufbx)
add_library(ufbx STATIC ${ufbx_SOURCE_DIR}/ufbx.c)
target_include_directories(ufbx PUBLIC ${ufbx_SOURCE_DIR})
FetchContent_Declare(eigen URL https://gitlab.com/libeigen/eigen/-/archive/3.4.0/eigen-3.4.0.tar.gz SOURCE_SUBDIR none)
FetchContent_MakeAvailable(eigen)

file(GLOB HH_CORE ${HH_SRC}/scene/*.cpp ${HH_SRC}/io/*.cpp ${HH_SRC}/paint/*.cpp)
list(APPEND HH_CORE ${HH_SRC}/view/Camera.cpp ${HH_SRC}/view/SceneGeometry.cpp)
# (the paint room's bridge to image editors needs the GUI)
list(FILTER HH_CORE EXCLUDE REGEX "paint/Bridge\\.cpp$")

add_executable(hhcli hhcli.cpp ${HH_CORE})
target_include_directories(hhcli PRIVATE ${HH_SRC})
target_include_directories(hhcli SYSTEM PRIVATE ${eigen_SOURCE_DIR})
target_compile_definitions(hhcli PRIVATE EIGEN_MPL2_ONLY)
target_compile_options(hhcli PRIVATE -w)
target_link_libraries(hhcli PRIVATE Qt6::Core Qt6::Gui ufbx)
