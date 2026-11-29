# Aexus Engineers

Seven fictional portraits for Aexus Bot. Slate, Pine, Alloy and Ember form the engineer series. Vector, Alder and Rhône form the research series. The names identify appearances. The company assigns roles and permissions independently.

The built-in image generator produced the original artwork from the maintainer's style reference. The production direction was fictional professionals around age 30, with sculpted illustration, focused expressions, charcoal technical workwear, and consistent circular framing. The final artwork uses close head crops, understated hairstyles and direct eye contact. The avatar build lifts the white Aexus mark from the app artwork and places it on clear fabric.

The two atlases and selected Vector portrait in `source/` generate cropped `portraits/*.webp` and looping `motion/*.webp`. The rig uses source-specific eyelid landmarks for blinking. Head motion fades out at the neck so the clothing and Aexus mark stay fixed. Rebuild both formats with `node scripts/build-engineer-avatars.mjs`. The renderer plays the animation during visible activity and in staggered idle bursts. Off-screen and reduced-motion surfaces use static frames.

The Aexus series is preferred for new character assignments. Existing Grok Bot assignments remain available during the transition. The user's profile photo uses the separate profile editor.
