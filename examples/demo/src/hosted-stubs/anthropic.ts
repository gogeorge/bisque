// The hosted demo's stand-in for @anthropic-ai/sdk: the page runs the scripted model only.
export default class Anthropic {
  constructor() {
    throw new Error("the hosted demo runs the scripted stand-in, not a real model");
  }
}
