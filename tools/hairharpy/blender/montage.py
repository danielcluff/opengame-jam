"""blender -b --python montage.py -- out.png a.png b.png … : the pictures side by side (same height)."""
import sys, bpy, numpy as np
a = sys.argv[sys.argv.index('--') + 1:]
out, ins = a[0], a[1:]
imgs = [bpy.data.images.load(p) for p in ins]
H = max(i.size[1] for i in imgs); W = sum(i.size[0] for i in imgs)
buf = np.ones((H, W, 4), dtype=np.float32)
x = 0
for i in imgs:
    w, h = i.size
    px = np.array(i.pixels[:], dtype=np.float32).reshape(h, w, 4)
    buf[H - h:, x:x + w] = px; x += w
o = bpy.data.images.new('m', W, H, alpha=True); o.pixels = buf.ravel(); o.filepath_raw = out; o.file_format = 'PNG'; o.save()
