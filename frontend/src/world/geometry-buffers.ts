import { MeshoptDecoder } from 'meshoptimizer';
import type { Manifest } from './format';
import { decodeVertices } from './geometry';
import type { worldResources } from './resources';

export function uploadWorldGeometry(
  gl: WebGL2RenderingContext,
  resources: ReturnType<typeof worldResources>,
  manifest: Manifest,
  limit: number,
  indexPayload: Uint8Array,
  vertexPayload: Uint8Array,
  instancePayload: Uint8Array | null,
) {
  const geometrySpec = manifest.geometry,
    vertexArray = gl.createVertexArray();
  resources.retain(() => gl.deleteVertexArray(vertexArray));
  gl.bindVertexArray(vertexArray);
  const indices = new Uint32Array(geometrySpec.indices);
  MeshoptDecoder.decodeIndexBuffer(
    new Uint8Array(indices.buffer),
    geometrySpec.indices,
    4,
    indexPayload,
  );
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, resources.buffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  const vertices = decodeVertices(manifest, vertexPayload, indices);
  gl.bindBuffer(gl.ARRAY_BUFFER, resources.buffer());
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  const bufferBytes = indices.byteLength + vertices.byteLength;
  for (const [index, count, type, offset, norm, integer] of [
    [0, 3, gl.FLOAT, 0, 0, 0],
    [1, 3, gl.BYTE, 12, 1, 0],
    [2, 4, gl.BYTE, 16, 1, 0],
    [3, 2, gl.FLOAT, 20, 0, 0],
    [4, 2, gl.UNSIGNED_SHORT, 28, 1, 0],
    [5, 4, gl.UNSIGNED_BYTE, 32, 1, 0],
    [6, 4, gl.UNSIGNED_BYTE, 36, 1, 0],
    [7, 2, gl.FLOAT, 40, 0, 0],
    [8, 2, gl.UNSIGNED_SHORT, 48, 0, 1],
    [9, 1, gl.UNSIGNED_BYTE, 52, 0, 1],
    [10, 4, gl.UNSIGNED_BYTE, 56, 1, 0],
    [11, 1, gl.UNSIGNED_SHORT, 54, 0, 1],
  ]) {
    gl.enableVertexAttribArray(index);
    if (integer) gl.vertexAttribIPointer(index, count, type, geometrySpec.stride, offset);
    else gl.vertexAttribPointer(index, count, type, !!norm, geometrySpec.stride, offset);
  }
  gl.bindVertexArray(null);
  // Instance records (four RGBA32UI texels each) are read by the vertex stage from the last
  // combined texture unit, outside the fragment units the materials use.
  const instanceUnit = (gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number) - 1;
  const instanceColumns = Math.min(limit, 4096) & ~3;
  const instanceWords = instancePayload
    ? new Uint32Array(
        instancePayload.buffer,
        instancePayload.byteOffset,
        instancePayload.byteLength / 4,
      )
    : new Uint32Array(4);
  const instanceRows = Math.ceil(instanceWords.length / 4 / instanceColumns);
  if (instanceRows > limit)
    throw Error(`This device's ${limit}-pixel texture limit is below this map's instance table`);
  const instanceTexture = resources.texture();
  gl.bindTexture(gl.TEXTURE_2D, instanceTexture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, instanceColumns, instanceRows);
  const instanceTexels = new Uint32Array(instanceColumns * instanceRows * 4);
  instanceTexels.set(instanceWords);
  gl.texSubImage2D(
    gl.TEXTURE_2D,
    0,
    0,
    0,
    instanceColumns,
    instanceRows,
    gl.RGBA_INTEGER,
    gl.UNSIGNED_INT,
    instanceTexels,
  );
  for (const parameter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
    gl.texParameteri(gl.TEXTURE_2D, parameter, gl.NEAREST);
  return {
    vertexArray,
    indices,
    vertices,
    bufferBytes,
    instanceUnit,
    instanceColumns,
    instanceTexture,
  };
}
