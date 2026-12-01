import { useMemo } from 'react';

function Box({
  position,
  size,
  color = '#c4ac8e',
}: {
  position: [number, number, number];
  size: [number, number, number];
  color?: string;
}) {
  return (
    <mesh position={position} castShadow receiveShadow>
      <boxGeometry args={size} />
      <meshStandardMaterial color={color} roughness={0.94} />
    </mesh>
  );
}
export default function SampleCourtyard() {
  const buildings = useMemo(
    () => [
      { p: [-22, 5, -8], s: [9, 10, 24], c: '#c6b294' },
      { p: [22, 6, -5], s: [10, 12, 28], c: '#d8c6a6' },
      { p: [-9, 4, -23], s: [18, 8, 8], c: '#d8c6a6' },
      { p: [12, 6, -24], s: [12, 12, 8], c: '#ad9984' },
      { p: [-23, 3, 15], s: [8, 6, 14], c: '#a78a6d' },
      { p: [23, 4, 18], s: [8, 8, 12], c: '#c6b294' },
      { p: [-9, 2.4, 22], s: [18, 4.8, 5], c: '#d8c6a6' },
      { p: [12, 2.4, 22], s: [12, 4.8, 5], c: '#c6b294' },
    ],
    [],
  );
  return (
    <group>
      <Box position={[0, -0.25, 0]} size={[70, 0.5, 70]} color="#c4b092" />
      <Box position={[0, -0.02, 0]} size={[21, 0.04, 35]} color="#d2c0a1" />
      {buildings.map((b, i) => (
        <group key={i}>
          <Box
            position={b.p as [number, number, number]}
            size={b.s as [number, number, number]}
            color={b.c}
          />
          <Box
            position={[b.p[0], b.p[1] + b.s[1] / 2, b.p[2]]}
            size={[b.s[0] + 0.6, 0.4, b.s[2] + 0.6]}
            color="#9c8a73"
          />
          {Array.from({ length: 4 }, (_, j) => (
            <Box
              key={j}
              position={[b.p[0] + (j - 1.5) * 1.6, b.p[1] + 1, b.p[2] + b.s[2] / 2 + 0.04]}
              size={[0.8, 1.4, 0.1]}
              color="#4f605b"
            />
          ))}
        </group>
      ))}
      {[-14, 14].map((x) => (
        <group key={x} position={[x, 0, 0]}>
          <Box position={[0, 1.7, 0]} size={[2, 3.4, 6]} color="#bfa789" />
          <Box position={[0, 3.5, 0]} size={[2.4, 0.3, 6.4]} color="#d5c2a4" />
        </group>
      ))}
      <group position={[6, 0, -5]}>
        <Box position={[0, 1, 0]} size={[2, 2, 2]} color="#8a795e" />
        <Box position={[2.1, 1, 0]} size={[2, 2, 2]} color="#998668" />
        <Box position={[1, 3, 0]} size={[2, 2, 2]} color="#9c8764" />
        {[0, 2.1].map((x) => (
          <Box key={x} position={[x, 1, 1.02]} size={[0.1, 2, 0.05]} color="#494e48" />
        ))}
      </group>
      <group position={[-7, 0, 7]}>
        <Box position={[0, 0.6, 0]} size={[3, 1.2, 2]} color="#8c806a" />
        <Box position={[0, 1.25, 0]} size={[3.2, 0.15, 2.2]} color="#a29780" />
      </group>
      {[-1, 1].map((x) => (
        <group key={x} position={[x * 17, 0, -17]}>
          <mesh position={[0, 3.5, 0]} castShadow>
            <cylinderGeometry args={[0.22, 0.4, 7, 8]} />
            <meshStandardMaterial color="#766c54" />
          </mesh>
          {Array.from({ length: 7 }, (_, i) => (
            <mesh
              key={i}
              position={[Math.cos(i * 0.9) * 1.8, 7.1, Math.sin(i * 0.9) * 1.8]}
              rotation={[0.3, i * 0.9, 0.15]}
              castShadow
            >
              <sphereGeometry args={[1, 8, 5]} />
              <meshStandardMaterial color="#59664a" />
            </mesh>
          ))}
        </group>
      ))}
      <mesh position={[0, 0.015, -5]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[2.1, 2.18, 48]} />
        <meshBasicMaterial color="#9d6750" />
      </mesh>
    </group>
  );
}
