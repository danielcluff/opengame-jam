# Modular character assembly plan

**Build one body and one humanoid rig.** Use the underwear arms, abdomen and pelvis, an original pair of hands, the dressed upper-body silhouette and legs, and a choice of bare or shod feet. Fit the briefs, top, dress and pointed sleeves to that body. The shared open-foot leg mesh takes a thigh-high or skin texture. Both looks share proportions, hand poses, animations and a replacement head.

## What the two files contain

I inspected both saved meshes in Blender, compared the hands with and without their textures, and took horizontal sections through the neck, hips, legs and feet. The front, right and underwear turnaround images are the design references. The figure below shows the actual meshes.

![Front views of both source meshes, close-ups of the hand geometry and sleeve, and a top-down section through the skirt and hips](character-mesh-study.png)

| Source | Vertices | Faces | What matters for assembly |
| --- | ---: | ---: | --- |
| `dressed.blend` | 98,547 | 99,256 | The high collar, sleeveless bodice, flared skirt, stocking line and heeled shoe establish the outfit. The sleeve point is already built into the back of the hand. The lower legs and shoes contain closely nested surfaces. |
| `Underwear.blend` | 99,455 | 100,010 | The bare hands have clearer thumb webs and rounder fingertips. The pelvis carries the preferred seat shape, and the bare feet have modeled toes. At the same source height, the neck section measures about 84 mm across versus 69 mm on the dressed model. |

Each file has one mesh object, one material, one UV map and four packed texture maps. Almost the entire character belongs to one connected mesh in each file. Both bodies are about 1.903 m tall in the saved poses and have no armature, vertex groups or shape keys. Most faces are already quads. The work is to give the joints usable edge flow, separate the clothing and recover skin where a garment occupies the surface.

## 1. Establish the shared body

In a new assembly file, align the donors using the centerline, soles, pelvis, shoulders, elbows, wrists and knees. Their overall heights agree, but their arm angles and ankle centers differ. Keep the source surfaces available for projection. Judge proportions against front and side silhouettes and use the underwear turnaround for the back.

| Body region | Source and boundary | Treatment |
| --- | --- | --- |
| Neck, shoulders and upper torso | Dressed collar, shoulder width, armholes and chest profile, with exposed anatomy from the underwear upper torso | Reconstruct skin under the collar and bodice. Carry the slimmer neck into the clavicles and keep the shoulder cap and armpit on the torso side of each arm cut. Fit the sports top to this same chest. |
| Abdomen, pelvis and upper thighs | Underwear donor from the lower rib cage, where the chest starts to curve outward, through the waist, briefs and seat, down to the top of each thigh-high | Keep this as one shaping region. Blend the upper edge into the rib cage across several rows. Preserve the side and rear pelvis profiles. Reconstruct skin beneath the briefs and derive the separate briefs from their original waistband and leg openings. |
| Legs | Dressed donor from the thigh-high line through knees and calves to the ankle | Keep the exterior silhouette as one open-foot leg surface, discard incidental inner layers in the working copy, and add knee loops for the deep skate crouch. Put the stocking band and fabric detail in the thigh-high material so the same geometry reads as skin with the barefoot texture. |

Weld the torso, shoulders, arms, pelvis and leg construction joins into continuous skin. The deliberate footwear boundary stays modular. Review a bare-surface turntable and a rough dressed overlay before UV work. This is the cheapest point to adjust neck width, chest projection or hip position.

## 2. Build one pair of hands and the pointed sleeves

Use **the left arm and hand as the master**. Retain the underwear upper arm and forearm. Use the supplied Meshy left hand (lh.blend) as the shape source. Rebuild the palm, thumb web and finger loops for deformation, and fit short, rounded natural nails. Revision 10 has 2,499 triangles per hand including the wrist join and nails. Join the hand above the wrist bone. Use the character’s skin material and keep the back of the hand free of jewelry.

1. Review the bare hand, the fitted cuff, thumb opposition and the grip on the left side. Once the left arm is approved, mirror its geometry, nails, cuff and weights to the right and verify bone names, normals, UVs and the mirrored grip.
2. Texture the shared arm from the upper arm to the wrist. Build a removable hand panel with a continuous cuff that wraps the full wrist, including the palm side. Match the cuff color and fit to the textured arm at the join. Give the panel width at the wrist, then run two straight edges toward the tip as seen from the back of the open hand. Conform the panel to the hand in profile and keep the palm and finger webs free.
3. End the V at the **finger-side edge of the middle finger’s base knuckle**. Match the panel’s weights to the skin directly underneath. Check its position from above and in profile through an open palm, full fist, wrist bend and weapon grip. Both outfits use the same fingers and grip animation.

## 3. Fit the dress over the underwear body

Retain the dressed model’s high light-colored collar and bodice, dark waist, flare, hem height and fold rhythm. Trace a clean garment exterior and rebuild the armholes, collar and hem with visible inner faces where the camera can see them. The source front has openings between some lower panels. Overlap or close those folds to recover the continuous front hem in the dressed concept.

Fit the briefs first and keep them equipped under the dress. In two horizontal sections through the hips in the saved poses, the underwear seat reaches **about 8–9 mm behind the dress**, while the skirt already has extra width at the sides. Start by moving the rear and rear-side panels around the fitted briefs. Feather that change into the waist and flare, then remeasure in the shared pose. Preserve the front profile and the gap between the hem and the stocking tops.

Bind the bodice to the torso. Start the skirt with pelvis and upper-thigh weighting and test it with a long stride and deep crouch. Add hem controls or a corrective shape where those poses need extra room. Use outfit-specific visibility masks only on fully covered skin. Keep the briefs and any legs visible through or below the hem.

## 4. Make the feet interchangeable

Keep the underwear feet for their toe shapes and the dressed shoes for their toe box, sole stripe and block heel. The barefoot switch removes only the shoes, reveals the bare feet and applies the skin texture to the same open-foot thigh-high geometry. Match the skin material to the upper thigh at the stocking line and to the foot at the ankle, including color, roughness and normals.

Establish a ring just above the ankle bend, with enough room below the calf to blend both sources. Match its vertex count, order, positions, normals and skin weights on both foot modules. Match UV scale across the exposed seam. Use the same ankle and ball-of-foot pivots.

Fit each module in profile. Allow a footwear-specific foot pose or ground offset for the raised heel. Check heel and ball contact in idle, walking, toe-off and landing. Swap feet in the same animation frame and inspect the ankle for a gap, shading line or jump in height.

| Preset | Visible pieces |
| --- | --- |
| Fully dressed | Shared body, briefs, dress, pointed sleeves, stocking-textured legs and heeled shoes |
| Underwear / barefoot | Same body, sports top, briefs, skin-textured thigh-high geometry and bare feet |
| Dress / barefoot fit check | Dress, sleeves and briefs stay equipped. Show the bare feet and apply the skin texture to the thigh-high geometry. |

## 5. Replace the head

Use the concept’s eye spacing, upper-lid shape, nose profile, chin and jaw as the likeness targets. With the source textures off, much of the eye and mouth definition disappears, and the bangs merge into parts of the face. Keep both generated heads as size and color references.

First fit-test an existing anime head base. One concrete candidate is pixiv’s **β Ver AvatarSample_1**, which pixiv lists as CC0. Inspect the actual mesh for clean eyelid and mouth boundaries, usable face UVs, a head rotation pivot, and a neck opening that can match the body. Record the source if adopted. If its proportions require distorting the eyes or jaw to match this character, build a custom head around the same landmarks. [Pixiv’s model and license page](https://vroid.pixiv.help/hc/en-us/articles/360012381793)

Review the head bald in front, three-quarter and profile views on the finished neck, with the high collar both on and off. Make a neutral face, blink and one dialogue expression using the project’s eye and mouth texture-swap approach. Check the likeness and outline at dialogue distance before committing to the full expression set or growing the hair around it. [Project character pipeline](tech.md#character--animation-pipeline)

## 6. Build hair that responds to wind

Start with the approved scalp, part and hairline. Lay out the fringe, longer face-framing pieces, crown and layered back against all three views. A fitted opaque scalp cap supplies coverage when wind lifts the outer hair. Build the copper color bands, tapered tips and overlapping locks into the rest pose so the cut reads from behind during play.

**Each visible anime hair lock moves independently.** Author each lock on its own guide curve, sweep a tapered mesh along it and give it a fixed scalp root and movable segments down to the tip. Keep adjacent locks topologically separate. They can share a material and a skinned mesh at export while retaining independent guide IDs and motion. Paint fine strand detail within each lock.

Prototype one bang, one side lock and one long back lock before building the full scalp. Give the bang shorter travel and the long locks more tip freedom. Have the runtime drive each guide from wind and head acceleration with damping, length constraints and simple head, shoulder and back colliders. Check crosswind from both sides, a sudden turn, and settling after wind stops. With simulation disabled, the locks should still follow the head and hold their rest silhouette.

## Build order and review points

| Review | What to show | What to resolve |
| --- | --- | --- |
| 1. Proportions and cuts | Aligned sources, intended cut lines, shared torso and pelvis blockout, both feet in profile | Approve the neck, shoulder joins, seat and dress clearance from front, side and rear. |
| 2. Deformation and swaps | One finished arm and sleeve, both foot modules, rough dress and briefs on a test rig | Check the sleeve point over the middle finger’s base knuckle in a fist and grip. Test overhead reach, crouch, stride and landing. Switch presets under the same lighting and inspect the ankle and upper thigh for a visible seam. |
| 3. Head and hair | Bald head in three views, expression sample, then three independently moving test locks | Approve the likeness, silhouette and wind response before finishing the full hairstyle. |
| 4. In-game proof | Both outfits on one skinned GLB rig, one retargeted clip, wind on/off, gameplay and dialogue views | Check exposed seams, hem and briefs, foot plant, toon outlines and frame cost. Size the remaining texture and hair budget from this test. |

For the game export, bind all modules to one skeleton in the same rest pose. Transfer shared skin weights before splitting the foot boundary. Reproject useful colors to the new UVs, give skin, garments, face and hair controllable material regions, and check for highlights or shadows painted into the donor textures under the game's toon lighting. Test the character against the current 1.8 m player capsule and 1.55 m dialogue eye target before settling the final scale. [Player capsule](../packages/game/src/pmove.ts) · [Dialogue framing](../packages/game/src/dialogue/stage.ts)

The first build deliverable after approval is the **aligned body blockout with the cut lines visible**.
