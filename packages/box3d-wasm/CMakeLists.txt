cmake_minimum_required(VERSION 3.22)
project(box3d_wasm LANGUAGES C CXX)

# Box3D as a subproject: single-threaded, no samples/tests (those are top-level only upstream).
set(BOX3D_DISABLE_SIMD OFF CACHE BOOL "" FORCE)
add_subdirectory(box3d)

add_executable(box3d_wasm src/shim.c)
target_link_libraries(box3d_wasm PRIVATE box3d::box3d)
target_compile_options(box3d_wasm PRIVATE -msimd128 -msse2)
set_target_properties(box3d_wasm PROPERTIES OUTPUT_NAME "box3d" SUFFIX ".mjs")

target_link_options(box3d_wasm PRIVATE
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createBox3D
  -sENVIRONMENT=web,worker,node
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=33554432
  -sFILESYSTEM=0
  -sEXPORTED_FUNCTIONS=_malloc,_free
  -sEXPORTED_RUNTIME_METHODS=HEAPF32,HEAP32,HEAPU8
  $<$<CONFIG:Debug>:-sASSERTIONS=2>
)
