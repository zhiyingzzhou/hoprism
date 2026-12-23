export async function readGlobePixels(canvas) {
  const png = await canvas.screenshot({
    scale: "css",
    style: ".globe-overlay { visibility: hidden !important; }",
  });
  return canvas.evaluate(async (_, base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const layer = new OffscreenCanvas(image.width, image.height).getContext("2d");
    layer.drawImage(image, 0, 0);
    const { width, height, data } = layer.getImageData(0, 0, image.width, image.height);
    image.close();
    let landEdges = 0;
    let centerLightness = 0;
    let centerSamples = 0;
    const radius = 0.32 * Math.min(width, height);
    const centerRadius = 0.1 * Math.min(width, height);
    for (let row = 1; row < height; row++) {
      for (let column = 1; column < width; column++) {
        const distance = Math.hypot(column - width / 2, row - height / 2);
        if (distance > radius) continue;
        const offset = (row * width + column) * 4;
        if (Math.abs(data[offset + 2] - data[offset - 2]) > 35) landEdges++;
        if (distance < centerRadius) {
          centerLightness += (data[offset] + data[offset + 1] + data[offset + 2]) / 3;
          centerSamples++;
        }
      }
    }
    return { landEdges, centerLightness: centerLightness / centerSamples };
  }, png.toString("base64"));
}
