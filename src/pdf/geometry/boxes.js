import { GEOMETRY_LIMITS } from './limits.js';

export class GeometryError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'GeometryError';
    this.code = code;
  }
}

export function roundPt(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

export function validateBox(box, limits = GEOMETRY_LIMITS) {
  const x = Number(box?.x);
  const y = Number(box?.y);
  const width = Number(box?.width);
  const height = Number(box?.height);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    throw new GeometryError('invalid_box', 'Page box must have finite coordinates.');
  }
  if (
    width < limits.minPageSizePt ||
    height < limits.minPageSizePt ||
    width > limits.maxPageSizePt ||
    height > limits.maxPageSizePt
  ) {
    throw new GeometryError(
      'box_bounds',
      `Page dimensions must be between ${limits.minPageSizePt} and ${limits.maxPageSizePt} pt.`,
    );
  }
  return {
    x: roundPt(x),
    y: roundPt(y),
    width: roundPt(width),
    height: roundPt(height),
  };
}

export function boxesEqual(a, b, epsilon = 0.05) {
  if (!a || !b) {
    return a === b;
  }
  return (
    Math.abs(a.x - b.x) <= epsilon &&
    Math.abs(a.y - b.y) <= epsilon &&
    Math.abs(a.width - b.width) <= epsilon &&
    Math.abs(a.height - b.height) <= epsilon
  );
}

export function computeCropBoxFromMargins(boundsBox, margins, limits = GEOMETRY_LIMITS) {
  const top = Number(margins?.top ?? 0);
  const right = Number(margins?.right ?? 0);
  const bottom = Number(margins?.bottom ?? 0);
  const left = Number(margins?.left ?? 0);

  if (
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom) ||
    !Number.isFinite(left)
  ) {
    throw new GeometryError('invalid_margins', 'Crop margins must be finite numbers.');
  }
  if (top < 0 || right < 0 || bottom < 0 || left < 0) {
    throw new GeometryError('negative_margins', 'Crop margins cannot be negative.');
  }

  const width = boundsBox.width - left - right;
  const height = boundsBox.height - top - bottom;
  if (width < limits.minPageSizePt || height < limits.minPageSizePt) {
    throw new GeometryError(
      'crop_too_small',
      `Resulting crop size must be at least ${limits.minPageSizePt} pt.`,
    );
  }

  return validateBox(
    {
      x: boundsBox.x + left,
      y: boundsBox.y + bottom,
      width,
      height,
    },
    limits,
  );
}

export function computeMarginsFromCropBox(boundsBox, cropBox) {
  return {
    left: roundPt(Math.max(0, cropBox.x - boundsBox.x)),
    bottom: roundPt(Math.max(0, cropBox.y - boundsBox.y)),
    right: roundPt(
      Math.max(0, boundsBox.x + boundsBox.width - (cropBox.x + cropBox.width)),
    ),
    top: roundPt(
      Math.max(0, boundsBox.y + boundsBox.height - (cropBox.y + cropBox.height)),
    ),
  };
}

export function constrainCropBox(
  candidate,
  boundsBox,
  {
    lockAspect = false,
    targetRatio = null,
    minSize = GEOMETRY_LIMITS.minPageSizePt,
  } = {},
) {
  let x = Math.max(boundsBox.x, Number(candidate.x) || boundsBox.x);
  let y = Math.max(boundsBox.y, Number(candidate.y) || boundsBox.y);
  let width = Math.max(minSize, Number(candidate.width) || boundsBox.width);
  let height = Math.max(minSize, Number(candidate.height) || boundsBox.height);

  if (x + width > boundsBox.x + boundsBox.width) {
    width = Math.max(minSize, boundsBox.x + boundsBox.width - x);
  }
  if (y + height > boundsBox.y + boundsBox.height) {
    height = Math.max(minSize, boundsBox.y + boundsBox.height - y);
  }

  if (lockAspect && targetRatio && targetRatio > 0) {
    if (width / height > targetRatio) {
      width = height * targetRatio;
      if (width < minSize) {
        width = minSize;
        height = Math.min(boundsBox.y + boundsBox.height - y, width / targetRatio);
      }
    } else {
      height = width / targetRatio;
      if (height < minSize) {
        height = minSize;
        width = Math.min(boundsBox.x + boundsBox.width - x, height * targetRatio);
      }
    }
  }

  x = Math.min(x, boundsBox.x + boundsBox.width - width);
  y = Math.min(y, boundsBox.y + boundsBox.height - height);

  return {
    x: roundPt(x),
    y: roundPt(y),
    width: roundPt(width),
    height: roundPt(height),
  };
}
