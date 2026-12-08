export function centerCropRect(width, height, ratio) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1 ||
    (ratio !== null && (!Number.isFinite(ratio) || ratio <= 0))
  ) {
    throw new Error('图片尺寸或裁剪比例无效');
  }

  if (ratio === null) {
    return { x: 0, y: 0, width, height };
  }

  const sourceRatio = width / height;
  if (sourceRatio > ratio) {
    const cropWidth = height * ratio;
    return { x: (width - cropWidth) / 2, y: 0, width: cropWidth, height };
  }

  const cropHeight = width / ratio;
  return { x: 0, y: (height - cropHeight) / 2, width, height: cropHeight };
}

export function gridCropRects(width, height, rows, columns, maxCells = 100) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !Number.isInteger(rows) ||
    !Number.isInteger(columns) ||
    width < 1 ||
    height < 1 ||
    rows < 1 ||
    columns < 1 ||
    rows * columns > maxCells ||
    rows > height ||
    columns > width
  ) {
    throw new Error(`网格参数无效；每张图片最多切分 ${maxCells} 格`);
  }

  return Array.from({ length: rows * columns }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const left = Math.floor(column * width / columns);
    const top = Math.floor(row * height / rows);
    const right = Math.floor((column + 1) * width / columns);
    const bottom = Math.floor((row + 1) * height / rows);
    return {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    };
  });
}
