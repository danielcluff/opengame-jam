// Conversation depth of field (post pass). The conversation camera focuses on whoever is speaking; anything much
// nearer than the focus (the other character's shoulder in the foreground of an over-the-shoulder shot) and anything
// far behind softens into a bokeh disk blur. Driven per frame by ConversationStage (packages/game/src/dialogue/stage.ts);
// amount is 0 outside conversations, so the shader branch is skipped at rest.

import { uniform } from 'three/tsl';

export const conversationPost = {
  /** Overall strength 0..1 (ramps with the conversation camera blend; 0 = off). */
  amount: uniform(0),
  /** Distance from the camera to the focused subject along the view axis (m). */
  focus: uniform(5),
  /** Depth in front of the focus (m) where near blur begins / reaches full strength. */
  nearStart: uniform(0.6),
  nearEnd: uniform(2.4),
  /** Depth behind the focus (m) where far blur begins / reaches full strength. */
  farStart: uniform(1.4),
  farEnd: uniform(6),
  /** Bokeh disk radius at full near / far blur, as a fraction of the view height. */
  nearRadius: uniform(0.018),
  farRadius: uniform(0.007),
};
