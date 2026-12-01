import Link from '@docusaurus/Link';
import CodeBlock from '@theme/CodeBlock';
import Layout from '@theme/Layout';
import ThemedImage from '@theme/ThemedImage';
import styles from './index.module.css';

// Screenshots live in docs/images (captured by scripts/capture.mjs from the running app with
// the public Mirage fixture) and are copied beside the synced pages.
const shot = (name) => require(`@site/.generated/docs/images/${name}.webp`).default;

const features = [
  {
    title: 'The real maps in 3D',
    text: "Maps are rebuilt from Valve's compiled worlds on your server, with the game's materials, baked lighting, fog and colour grading, drawn by a WebGL2 port of the CS2 shaders.",
  },
  {
    title: 'Every perspective',
    text: "First-person POV with the player's recorded aim, follow camera, free camera, overhead with player arrows through roofs, and a calibrated 2D radar view.",
  },
  {
    title: 'Review tools',
    text: 'Round and event timeline, kill and utility replays, scoreboard, economy, recorded inputs and crosshairs, game sound, recorded voice and chat, and private notes.',
  },
  {
    title: 'Private by default',
    text: 'Demos belong to their uploader until shared. Optional guest uploads, closed private instances, passkeys and two-factor sign-in.',
  },
  {
    title: 'Steam and FACEIT',
    text: 'Import Premier, Competitive and Wingman matches from Steam match history or the replays folder, and FACEIT matches with an approved download token.',
  },
  {
    title: 'Any screen',
    text: 'Desktop, tablet, phone and TV, with keyboard, touch and remote navigation, in English and French, light and dark.',
  },
];

const desktop = 1440 / 900;
const phone = 390 / 844;
const gallery = [
  [
    {
      name: 'library',
      themed: true,
      ratio: desktop,
      alt: 'The library listing uploaded and imported demos with their map, rounds and date',
      caption: 'Your library: uploads and imported matches in one place.',
    },
    {
      name: 'viewer-overhead',
      ratio: desktop,
      alt: 'The overhead camera above a round in progress',
      caption: 'Overhead camera, with players visible through roofs.',
    },
  ],
  [
    {
      name: 'viewer-scoreboard',
      ratio: desktop,
      alt: 'The scoreboard over the overhead camera',
      caption: 'The recorded scoreboard, one key away.',
    },
    {
      name: 'viewer-2d',
      ratio: desktop,
      alt: 'The 2D tactical view with player positions and a grenade path',
      caption: '2D tactical view for any device.',
    },
    {
      name: 'phone-viewer',
      ratio: phone,
      alt: 'The viewer on a phone',
      caption: 'Phones keep the 3D view.',
    },
  ],
];

const quickStart = `mkdir cswatch && cd cswatch
curl -fsSLO https://raw.githubusercontent.com/Buco7854/cswatch/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/Buco7854/cswatch/main/.env.example
# Set APP_URL in .env to your public HTTPS origin, then:
docker compose pull && docker compose up -d`;

function Shot({ name, alt, themed = false, className }) {
  return themed ? (
    <ThemedImage
      className={className}
      alt={alt}
      sources={{ light: shot(`${name}-light`), dark: shot(`${name}-dark`) }}
    />
  ) : (
    <img className={className} alt={alt} src={shot(name)} loading="lazy" />
  );
}

export default function Home() {
  return (
    <Layout
      title="Self-hosted CS2 demo review"
      description="cswatch is a free, self-hosted Counter-Strike 2 demo viewer: upload or import a demo and review the match in 3D in the browser."
    >
      <main className={styles.page}>
        <section className={styles.hero}>
          <div className={styles.heroCopy}>
            <h1>Counter-Strike 2 demo review, on your own server</h1>
            <p>
              Upload a demo, or import it from Steam or FACEIT, and watch the match in 3D in the
              browser, from any player's eyes or from above. It runs on an ordinary CPU-only server
              behind your own HTTPS proxy.
            </p>
            <div className={styles.actions}>
              <Link className={styles.primary} to="/docs/getting-started">
                Install cswatch
              </Link>
              <Link className={styles.secondary} to="/docs/watching">
                Read the user guide
              </Link>
            </div>
            <p className={styles.meta}>Free software under the AGPL-3.0 · English and French</p>
          </div>
          <Shot
            themed
            className={styles.heroShot}
            name="viewer-pov"
            alt="The cswatch viewer playing a replay from a player's point of view, with the round timeline and player list"
          />
        </section>

        <section className={styles.features} aria-labelledby="features">
          <h2 id="features" className={styles.visuallyHidden}>
            Features
          </h2>
          {features.map((feature) => (
            <div key={feature.title} className={styles.feature}>
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
            </div>
          ))}
        </section>

        <section className={styles.gallery} aria-labelledby="tour">
          <h2 id="tour">A quick look</h2>
          {gallery.map((row, index) => (
            <div key={index} className={styles.galleryRow}>
              {row.map(({ name, themed, alt, caption, ratio }) => (
                // Grow in proportion to the aspect ratio: every image in a row is equally tall.
                <figure key={name} style={{ flex: `${ratio} 1 0` }}>
                  <Shot themed={themed} name={name} alt={alt} />
                  <figcaption>{caption}</figcaption>
                </figure>
              ))}
            </div>
          ))}
          <p className={styles.note}>
            Screenshots show a public demo on Mirage, drawn from the official map an instance
            prepares from Valve's servers, and synthetic accounts.
          </p>
        </section>

        <section className={styles.quickStart} aria-labelledby="quick-start">
          <div>
            <h2 id="quick-start">Quick start</h2>
            <p>
              You need Linux with Docker Compose and kernel 6.2 or newer, a reverse proxy that
              terminates HTTPS, and a few GB of disk for maps. Then open <code>APP_URL/setup</code>{' '}
              to create the first administrator.
            </p>
            <Link to="/docs/getting-started">Full installation guide →</Link>
          </div>
          <CodeBlock language="sh">{quickStart}</CodeBlock>
        </section>

        <section className={styles.content} aria-labelledby="content">
          <h2 id="content">Nothing is redistributed</h2>
          <p>
            Neither the repository nor the container images contain maps, models, sounds or artwork.
            Each instance downloads the official files from Valve's public Steam depots at runtime,
            for its own use, and converts them in networkless, resource-limited processes.{' '}
            <Link to="/docs/map-assets">How maps are prepared</Link>
          </p>
        </section>
      </main>
    </Layout>
  );
}
