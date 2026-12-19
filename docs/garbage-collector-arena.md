# Garbage Collector arena

The latest editor layout has catwalk radii of 88–100 m, 120–132 m and 152–164 m. Their floors are at 0, 50.51 and 101.02 m. The catwalks and boss reference platform set the scale. The concept art sets the clear glass silhouette, dark fill, purple feeds and broken rim.

| Feature | Placement |
| --- | --- |
| Intact bowl | Foot at the lower catwalk floor, wide body inside its opening, rim at 106 m |
| Basin mouth | Lower catwalk level, with a sealed floor beneath the intact glass |
| Fight floor | 70.71 m radius below the mouth, at −18.18 m |
| Surf remnants | Three curved glass segments, with launch pads on the fight floor and open runouts back toward the fight |
| Drains | North side of the basin, alongside the fight floor and above the two grinder wheels |

The current top catwalk is already 101 m above the bowl's foot. The first pass prioritizes the requested clearance above the top catwalk and keeps the existing deck heights.

Arrive with the bowl intact and the whole top of the arena clogged by the data streams' dumped boxes: a broad tumbled cap of purple junk cubes covers the fishbowl, the inner ring gap between the bowl and the outer ring, and the outer ring itself (with lower cubes piled around the bowl rim and ring and smaller cubes bobbing on the liquid surface), concealing most of the bowl beneath it. An invisible walkable floor sits just above the cube tops — a broad landing plateau over the pile plus a bridge to the Disintegrator deck — so the player can land on the pile and walk across it to the platform. The floor is removed as soon as the deck console starts the weapon cutscene (and with the heap whenever it breaks). The clog is indestructible by weapons; only the deck console's Disintegrator cutscene clears it: the heap and floaters blow apart, the glass shatters, the sealed mouth clears, and the feeds drain into the grinder. Breaking the clog sets the `collector-bowl-broken` event flag, which reveals the basin, water, pads and the Emberclaw Leviathan encounter; the broken state persists separately from boss completion. Once broken, use an inward launch from the lower ring to enter the basin and activate the boss fight. The shallow water and jagged outer rim stay in place. Three pads on the fight floor launch players onto curved glass banks. Each bank offers a route back into the fight from above. The perimeter escape pads are available after shattering.

Open the zone from the inspection deck or start at `?zone=garbage-collector-arena&save=off`.
