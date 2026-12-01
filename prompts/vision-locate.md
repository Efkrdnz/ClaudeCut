# vision-locate

Detect every **{{OBJECT}}** in each image. Images are labelled “Image 0”, “Image 1”, ….

For each image, return all instances as `box_2d` [ymin, xmin, ymax, xmax] normalised 0–1000.
- Include partly visible ones.
- Leave out anything that isn't clearly a {{OBJECT}}.
- At most 6 boxes per image, largest first.
