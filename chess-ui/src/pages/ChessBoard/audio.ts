import oggMove from "./sounds/move.ogg";
import oggCapture from "./sounds/capture.ogg";
import oggSelect from "./sounds/select.ogg";
import oggConfirm from "./sounds/confirm.ogg";
import oggNotify from "./sounds/notify.ogg";
import oggWin from "./sounds/win.ogg";
import oggLose from "./sounds/lose.ogg";

export enum Track {
  Move,
  Capture,
  Select,
  Confirm,
  Notify,
  Win,
  Lose,
}

type Sounds = {
  [key in Track]?: string | HTMLAudioElement;
};

class Sound {
  private sounds: Sounds = {};
  private enabled = true;

  constructor() {
    this.addSound(Track.Move, oggMove);
    this.addSound(Track.Capture, oggCapture);
    this.addSound(Track.Select, oggSelect);
    this.addSound(Track.Confirm, oggConfirm);
    this.addSound(Track.Notify, oggNotify);
    this.addSound(Track.Win, oggWin);
    this.addSound(Track.Lose, oggLose);
  }

  private addSound(track: Track, filename: string) {
    this.sounds[track] = filename;
  }

  toggle(enabled: boolean) {
    this.enabled = enabled;
  }

  async play(track: Track) {
    if (!this.enabled) {
      return;
    }
    let audio = this.sounds[track];
    if (!audio) {
      console.error("track not found", track);
      return;
    }
    if (typeof audio === "string") {
      audio = new Audio(audio);
      this.sounds[track] = audio;
    }
    try {
      await audio.play();
    } catch (e) {
      console.error("could not play track", track, e);
    }
  }
}

export const sound = new Sound();
