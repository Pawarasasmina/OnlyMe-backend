import ApiError from "../utils/ApiError.js";

export function worldCoverTrimTransforms(value) {
  if (value === undefined || value === null || value === "") return [];
  let trim = value;
  if (typeof trim === "string") { try { trim = JSON.parse(trim); } catch { throw new ApiError(400, "Invalid World cover trim"); } }
  const { start, end } = trim || {};
  if (![start, end].every(Number.isFinite) || start < 0 || end <= start || end - start > 30.000001) throw new ApiError(400, "Select a World cover video segment of up to 30 seconds");
  return [{ start_offset: start, end_offset: end }];
}

export function worldCoverCropTransforms(value) {
  if (value === undefined || value === null || value === "") return [];
  let crop = value;
  if (typeof crop === "string") {
    try { crop = JSON.parse(crop); } catch { throw new ApiError(400, "Invalid World cover crop"); }
  }
  const { x, y, width, height } = crop || {};
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width < .01 || height < .01 || width > 1 || height > 1 || x + width > 1.000001 || y + height > 1.000001) throw new ApiError(400, "World cover crop must stay inside the original media");
  // Decimal strings distinguish proportional dimensions (1.0) from pixels (1).
  return [
    { crop: "crop", x: x.toFixed(8), y: y.toFixed(8), width: width.toFixed(8), height: height.toFixed(8) },
    { crop: "fill", width: 1280, height: 720 },
  ];
}
