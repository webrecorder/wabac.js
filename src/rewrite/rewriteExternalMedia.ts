type WbInfo = {
  timestamp: string;
  url: string;
  prefix: string;
};

type MediaMetadata = {
  mediaType: string;
  url: string;
  videoId?: string;
  selector?: string;
  replaceWith?: string;
};

type MediaResponse = {
  media: MediaMetadata[];
};

async function sleep(timeout: number) {
  return new Promise((resolve) => setTimeout(resolve, timeout));
}

// Continually waits for `interval` until the passed `predicate`
// function returns true.
async function waitUntil(predicate: () => boolean, interval = 200) {
  while (!predicate()) {
    await sleep(interval);
  }
}

export async function waitUntilElement(
  selector: string,
  timeout = 1000,
  interval = 200,
): Promise<HTMLElement | null> {
  let node: HTMLElement | null = null;
  let stop = false;
  const waitP = waitUntil(() => {
    node = document.querySelector(selector);
    return stop || node !== null;
  }, interval);
  const timeoutP = new Promise((r) =>
    setTimeout(() => {
      stop = true;
      r("TIMEOUT");
    }, timeout),
  );
  await Promise.race([waitP, timeoutP]);
  return node;
}

class RewriteExternalMedia {
  prefix: string;
  url: string;
  timestamp: string;
  // observer: ResizeObserver | undefined;

  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wbinfo = (self as any).__wbinfo as WbInfo;

    this.prefix = wbinfo.prefix;
    this.url = wbinfo.url;
    this.timestamp = wbinfo.timestamp;
  }

  async getMediaInfo(): Promise<MediaResponse | undefined> {
    // mediainfo URL will be missing themeRefresh=1; if we were directed
    // to that version, make sure to delete that param.
    const parsed = new URL(this.url);
    parsed.searchParams.delete("themeRefresh");
    const response = await fetch(
      this.rewriteUrl(`urn:mediainfo:${parsed.toString()}`, "id_"),
    );
    if (!response.ok) {
      return;
    }
    const mediaMetadata: MediaResponse = await response.json();
    return mediaMetadata;
  }

  async patchVideos() {
    const mediaMetadata = await this.getMediaInfo();
    if (!mediaMetadata) {
      return;
    }

    for (const media of mediaMetadata.media) {
      const mediaType: string = media.mediaType;
      const mediaUrl: string = media.url;
      let selector: string;
      let replaceWith: string;
      switch (mediaType) {
        case "youtube":
          await this.patchYoutube(mediaUrl);
          break;
        case "replaceElement":
          selector = media.selector!;
          replaceWith = media.replaceWith!;
          await this.replaceElement(mediaUrl, selector, replaceWith);
          break;
      }
    }
  }

  async patchYoutube(fuzzyUrl: string) {
    // Currently, we're able to replay YouTube embeds without special handling.
    if (this.isYoutubeEmbed()) {
      return;
    }

    const videoElement = await waitUntilElement("video", 20000);
    if (!videoElement) {
      return;
    }

    if (!(await this.videoSourceExists(fuzzyUrl))) {
      return;
    }

    const source = document.createElement("source");
    source.setAttribute("src", this.rewriteUrl(fuzzyUrl, "oe_"));
    source.setAttribute("type", "video/mp4");

    // Note: original video element had `video-stream` and `html5-main-video`
    // classes, but the replacement video element will not be
    // positioned correctly if we copy those.
    const newVideo = document.createElement("video");
    newVideo.controls = true;
    newVideo.appendChild(source);
    // The original YouTube player has a fixed width and height,
    // but it seems to be reliable if we instead set it to 100%
    // and let it inherit the size from the parent container.
    newVideo.style.width = "100%";
    newVideo.style.height = "100%";

    // Before we replace the video element, make sure to kill the error element
    const error = await waitUntilElement("div.ytp-error", 20000);
    if (error) {
      error.remove();
    }

    // The on-click event that starts/pauses the video will sometimes
    // fail to notice that we've replaced the video element and so won't
    // trigger pause/playback as appropriate.
    // Tacking on a new event lets us be more confident it'll work.
    const player = await waitUntilElement(".html5-video-container");
    if (player) {
      player.addEventListener("click", () => {
        if (newVideo.paused) {
          void newVideo.play();
        } else {
          newVideo.pause();
        }
      });
    }

    videoElement.replaceWith(newVideo);
    await newVideo.play();
  }

  async replaceElement(url: string, selector: string, replaceWith: string) {
    const element: HTMLElement | null = document.querySelector(selector);
    if (!element) {
      return;
    }

    if (replaceWith == "video") {
      const source = document.createElement("source");
      source.setAttribute("src", this.rewriteUrl(url, "oe_"));
      source.setAttribute("type", "video/mp4");

      const video = document.createElement("video");
      video.controls = true;
      video.appendChild(source);

      element.replaceWith(video);
      await video.play();
    }
  }

  isYoutubeEmbed() {
    const parsed = new URL(this.url);
    if (parsed.host.match(/(www.)?(youtube.com|youtube-nocookie.com)/)) {
      return parsed.pathname.startsWith("/embed");
    }
    return false;
  }

  async videoSourceExists(fuzzyUrl: string): Promise<boolean> {
    const resp = await fetch(this.rewriteUrl(fuzzyUrl, "oe_"));
    return resp.ok;
  }

  rewriteUrl(url: string, modifier = ""): string {
    return `${this.prefix}${this.timestamp}${modifier}/${url}`;
  }
}

const rewriter = new RewriteExternalMedia();
await rewriter.patchVideos();
