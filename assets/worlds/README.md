# Marble worlds

Put each exported world in its own folder, then add a `worlds.json` entry pointing at it (copy
`template_marble_world`):

```
assets/worlds/<id>/world.spz      # Marble splat export (.spz preferred, or .ply)
assets/worlds/<id>/collider.glb   # optional Marble collider mesh, for walking
```

Keep each file under 100 MB (the GitHub Pages limit).
