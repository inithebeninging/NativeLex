/** Stage 14: fixed anchor items for the level test -- one word per tier for Part 1 and a second,
 * different word per tier for Part 2, always included when the pool has a question for them.
 *
 * Chosen from the real pool (3/3 seeds produce a multiple-choice question): single-sense words,
 * cefrpy level agrees with the sense level, sense frequency near the tier median, and everyday,
 * non-technical vocabulary, so their difficulty is clear. They make every test measure the same
 * reference points; the remaining items stay random.
 */
import type { Tier } from './levelTest.js';

export interface LevelTestAnchor {
  tier: Tier;
  /** 1 = always in Part 1; 2 = always in Part 2 when Part 2 is at this tier's level. */
  part: 1 | 2;
  spelling: string;
  senseId: string;
}

export const LEVEL_TEST_ANCHORS: readonly LevelTestAnchor[] = [
  { tier: 'B2_1', part: 1, spelling: 'neglect', senseId: 'wn::d4dfdc8fa613cf61831eccd31997a4ee409d4a97c02bf6db5a3fe793e08445c5::oewn-neglect__1.09.00..' },
  { tier: 'B2_1', part: 2, spelling: 'divorce', senseId: 'wn::becb7f739411947cc8ecdfd052078c48b941c0cae8e9e2a66dadc18e1680358c::oewn-divorce__1.04.00..' },
  { tier: 'B2_2', part: 1, spelling: 'passionate', senseId: 'wn::1314d3691a56cd1291fb9aa461070abbae3f70d272ddffdfd34a6b570d7ff4e2::oewn-passionate__3.00.00..' },
  { tier: 'B2_2', part: 2, spelling: 'wealthy', senseId: 'wn::22ff9d650ccd749b2d64f1b4e341b6818b64c59861cdff1470a8a2a45dd1f0f5::oewn-wealthy__5.00.00.rich.00' },
  { tier: 'B2_3', part: 1, spelling: 'testimony', senseId: 'wn::dc5bf53c3f91dedab83749dfd31979e7cfcee71cf158275193854ebdb888858e::oewn-testimony__1.10.00..' },
  { tier: 'B2_3', part: 2, spelling: 'accumulate', senseId: 'wn::d6a941bb49c5a35511d64bb2273f78091350f3abacd35bd6bfb5cb48cdc516a4::oewn-accumulate__2.30.00..' },
  { tier: 'C1_1', part: 1, spelling: 'diminish', senseId: 'wn::3516a9ecb3ad0f2d5faafecf24e8b8eb3adac89c21f3ade5afb31d350a827c9a::oewn-diminish__2.30.00..' },
  { tier: 'C1_1', part: 2, spelling: 'scrutiny', senseId: 'wn::b350cff5c91b437b7e85656b75de06b2b067995939a45864cac53d98a1d74363::oewn-scrutiny__1.04.00..' },
  { tier: 'C1_2', part: 1, spelling: 'prevalent', senseId: 'wn::ffca8896b62b0eb20174b430bef523fd2bbf5ccfaf880be6a880f04950447f16::oewn-prevalent__5.00.00.frequent.00' },
  { tier: 'C1_2', part: 2, spelling: 'unprecedented', senseId: 'wn::23502d91fe9da83aefd71319e00f493f5af801e944d1dcb60ccccd4ce8512e9a::oewn-unprecedented__3.00.00..' },
  { tier: 'C1_3', part: 1, spelling: 'concise', senseId: 'wn::544882875e2cf05e5d75ec711c4c3e0e102615edaa2c01eedd36fd5b01f50246::oewn-concise__3.00.00..' },
  { tier: 'C1_3', part: 2, spelling: 'undermine', senseId: 'wn::3282dfa3d5f923c6bafbb74e9e3aae9bf8e3a87fa66e848dfa8ba240ce4f5f91::oewn-undermine__2.41.00..' },
  { tier: 'C2_1', part: 1, spelling: 'tedious', senseId: 'wn::0481cbd03bfad6c3e659b495bb59619233d64cbf9005944d8369fc222427f9ba::oewn-tedious__5.00.00.uninteresting.00' },
  { tier: 'C2_1', part: 2, spelling: 'discern', senseId: 'wn::35f53219fb38a5880efe75fc64b72e8130de7e28f27d1c2ab252c60df68f87ce::oewn-discern__2.39.00..' },
  { tier: 'C2_2', part: 1, spelling: 'reticent', senseId: 'wn::8b75d306fda93557ca87d2aff76c39b503231a8a77b632ceb98c58c44a55b9a7::oewn-reticent__5.00.00.taciturn.00' },
  { tier: 'C2_2', part: 2, spelling: 'candid', senseId: 'wn::87891f557c71e17d1b5f652587d0cd6d07d93a5581bf9adb43b3f537ef5dd5b2::oewn-candid__5.00.00.ingenuous.00' },
  { tier: 'C2_3', part: 1, spelling: 'pernicious', senseId: 'wn::432783a964809fde7df899c5dfd7576a02f62e5ce2e5e8e911afabe75e516c82::oewn-pernicious__5.00.00.harmful.00' },
  { tier: 'C2_3', part: 2, spelling: 'caveat', senseId: 'wn::41e2b3466cea8fd47da61f68d3108b34f270dcfb41b251e4be47912a41471f69::oewn-caveat__1.10.01..' },
];
