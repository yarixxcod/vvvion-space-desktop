/*
 * The sound and the picture of one call for the Linux version of VVVion Space.
 *
 * WebKitGTK is built without WebRTC, so the page cannot call by itself. This program does it with GStreamer, which the web
 * engine needs anyway. It reads one JSON object per line from the input and writes one per line to the output:
 *
 *   in   open {video}, servers {ice}, offer {again}, remote {type, sdp}, ice {candidate, index}, microphone {on}, camera {on}, screen {on}
 *   out  ready, offer {sdp}, answer {sdp}, ice {candidate, index}, state {state}, camera {on}, error {text}
 *
 * The end of the input ends the call. The page side is src/lib/calls/desktop-media.ts in the repository of the site.
 */
#define GST_USE_UNSTABLE_API
#include <gst/gst.h>
#include <gst/sdp/sdp.h>
#include <gst/webrtc/webrtc.h>
#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define WIDTH 960
#define HEIGHT 540
/* GStreamer gives 96 to the repair of the picture without looking whether it is taken. */
#define VP8 100
#define BITRATE_MOST 1100000
#define BITRATE_LEAST 150000

static GMainLoop *loop;
static GstElement *pipe_, *rtc;
static GstElement *lens;            /* the camera or the screen, while it is on */
static GstPad *lens_pad;            /* where it enters the selector */
static JsonNode *servers;           /* what the site gave: STUN and TURN */
static GQueue early = G_QUEUE_INIT; /* addresses that came before the description */
static gboolean described, testing, has_screen, asking_lens;
static gboolean quiet;              /* the camera of a video call from the start: nobody waits for the answer about it */
static guint lens_wait;
static gint64 last_frame;           /* the last picture of the other side */
static GtkWidget *window;
static gint heard, seen;            /* for the test only */
static int bitrate = 800000;

typedef struct { int index; char *text; } Address;

/* ---------- words to the page ---------- */

static void say(JsonBuilder *made)
{
  g_autoptr(JsonNode) root = NULL;
  g_autofree char *text = NULL;
  json_builder_end_object(made);
  root = json_builder_get_root(made);
  text = json_to_string(root, FALSE);
  /* One call: lines of different threads never mix. */
  printf("%s\n", text);
  fflush(stdout);
  g_object_unref(made);
}
static JsonBuilder *word(const char *type)
{
  JsonBuilder *made = json_builder_new();
  json_builder_begin_object(made);
  json_builder_set_member_name(made, "type");
  json_builder_add_string_value(made, type);
  return made;
}
static void with_text(JsonBuilder *made, const char *name, const char *value)
{
  json_builder_set_member_name(made, name);
  json_builder_add_string_value(made, value);
}
static void say_error(const char *text)
{
  JsonBuilder *made = word("error");
  with_text(made, "text", text);
  say(made);
}
static void say_state(const char *state)
{
  JsonBuilder *made = word("state");
  with_text(made, "state", state);
  say(made);
}
static void say_camera(gboolean on)
{
  JsonBuilder *made = word("camera");
  json_builder_set_member_name(made, "on");
  json_builder_add_boolean_value(made, on);
  say(made);
}

static gboolean has(const char *name)
{
  GstElementFactory *found = gst_element_factory_find(name);
  if (!found) return FALSE;
  gst_object_unref(found);
  return TRUE;
}

/* ---------- the other side ---------- */

static gboolean window_tick(gpointer nothing)
{
  (void)nothing;
  if (!window) return G_SOURCE_REMOVE;
  /* A camera that was turned off sends nothing: the window with its last picture goes away. */
  gboolean fresh = last_frame && g_get_monotonic_time() - last_frame < 3 * G_USEC_PER_SEC;
  if (fresh != gtk_widget_get_visible(window)) {
    if (fresh) gtk_widget_show_all(window); else gtk_widget_hide(window);
  }
  return G_SOURCE_CONTINUE;
}
static GstPadProbeReturn on_frame(GstPad *pad, GstPadProbeInfo *info, gpointer nothing)
{
  (void)pad; (void)info; (void)nothing;
  last_frame = g_get_monotonic_time();
  g_atomic_int_inc(&seen);
  return GST_PAD_PROBE_OK;
}
static GstPadProbeReturn on_sound(GstPad *pad, GstPadProbeInfo *info, gpointer nothing)
{
  (void)pad; (void)nothing;
  GstBuffer *buffer = GST_PAD_PROBE_INFO_BUFFER(info);
  GstMapInfo map;
  if (buffer && gst_buffer_map(buffer, &map, GST_MAP_READ)) {
    const gint16 *sample = (const gint16 *)map.data;
    for (gsize i = 0; i < map.size / 2; i++) if (sample[i] > 600 || sample[i] < -600) { g_atomic_int_inc(&heard); break; }
    gst_buffer_unmap(buffer, &map);
  }
  return GST_PAD_PROBE_OK;
}

static gboolean show_window(gpointer data)
{
  GstElement *sink = data;
  GtkWidget *area = NULL;
  g_object_get(sink, "widget", &area, NULL);
  if (area) {
    window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(window), "VVVion Space: видео звонка");
    gtk_window_set_icon_name(GTK_WINDOW(window), "vvvion-space-desktop");
    gtk_window_set_default_size(GTK_WINDOW(window), WIDTH, HEIGHT);
    gtk_container_add(GTK_CONTAINER(window), area);
    /* The call goes on without its window; the picture comes back with the next one. */
    g_signal_connect(window, "delete-event", G_CALLBACK(gtk_widget_hide_on_delete), NULL);
    g_object_unref(area);
    g_timeout_add(500, window_tick, NULL);
  }
  gst_object_unref(sink);
  return G_SOURCE_REMOVE;
}

static void on_track(GstElement *from, GstPad *pad, gpointer nothing)
{
  (void)from; (void)nothing;
  if (GST_PAD_DIRECTION(pad) != GST_PAD_SRC) return;
  g_autoptr(GstCaps) caps = gst_pad_get_current_caps(pad);
  if (!caps) caps = gst_pad_query_caps(pad, NULL);
  const char *media = caps && gst_caps_get_size(caps) ? gst_structure_get_string(gst_caps_get_structure(caps, 0), "media") : NULL;
  gboolean voice = g_strcmp0(media, "audio") == 0;
  if (testing) g_printerr("track %s\n", media ? media : "?");
  gboolean show = !voice && has_screen && has("gtksink");
  g_autoptr(GError) error = NULL;
  GstElement *bin = gst_parse_bin_from_description(voice
    ? "queue ! rtpopusdepay ! opusdec plc=true use-inband-fec=true ! audioconvert ! audioresample ! capsfilter caps=audio/x-raw,format=S16LE,rate=48000,channels=2"
    : show ? "queue ! rtpvp8depay ! vp8dec ! videoconvert ! gtksink name=film sync=false"
           : "queue ! rtpvp8depay ! vp8dec ! fakesink name=film sync=false", TRUE, &error);
  if (!bin) { g_printerr("track: %s\n", error ? error->message : ""); return; }
  gst_bin_add(GST_BIN(pipe_), bin);
  if (voice) {
    g_autoptr(GstElement) ear = gst_bin_get_by_name(GST_BIN(pipe_), "ear_mix");
    g_autoptr(GstPad) out = gst_element_get_static_pad(bin, "src");
    if (testing) gst_pad_add_probe(out, GST_PAD_PROBE_TYPE_BUFFER, on_sound, NULL, NULL);
    gst_element_link(bin, ear);
  } else {
    g_autoptr(GstElement) film = gst_bin_get_by_name(GST_BIN(bin), "film");
    g_autoptr(GstPad) in = gst_element_get_static_pad(film, "sink");
    gst_pad_add_probe(in, GST_PAD_PROBE_TYPE_BUFFER, on_frame, NULL, NULL);
    if (show) g_idle_add(show_window, gst_object_ref(film));
  }
  gst_element_sync_state_with_parent(bin);
  g_autoptr(GstPad) sink = gst_element_get_static_pad(bin, "sink");
  if (gst_pad_link(pad, sink) != GST_PAD_LINK_OK) g_printerr("track: not linked\n");
}

/* ---------- the connection ---------- */

static void on_address(GstElement *from, guint index, char *candidate, gpointer nothing)
{
  (void)from; (void)nothing;
  if (!candidate || !*candidate) return;
  JsonBuilder *made = word("ice");
  with_text(made, "candidate", candidate);
  json_builder_set_member_name(made, "index");
  json_builder_add_int_value(made, index);
  say(made);
}
static void on_state(GstElement *from, GParamSpec *what, gpointer nothing)
{
  (void)what; (void)nothing;
  GstWebRTCPeerConnectionState state;
  g_object_get(from, "connection-state", &state, NULL);
  if (state == GST_WEBRTC_PEER_CONNECTION_STATE_CONNECTED) say_state("connected");
  else if (state == GST_WEBRTC_PEER_CONNECTION_STATE_DISCONNECTED) say_state("disconnected");
  else if (state == GST_WEBRTC_PEER_CONNECTION_STATE_FAILED) say_state("failed");
}

static void on_described(GstPromise *promise, gpointer type)
{
  GstWebRTCSessionDescription *made = NULL;
  if (gst_promise_wait(promise) == GST_PROMISE_RESULT_REPLIED)
    gst_structure_get(gst_promise_get_reply(promise), (const char *)type, GST_TYPE_WEBRTC_SESSION_DESCRIPTION, &made, NULL);
  gst_promise_unref(promise);
  if (!made) { say_error("Соединение не описано"); return; }
  g_signal_emit_by_name(rtc, "set-local-description", made, NULL);
  g_autofree char *text = gst_sdp_message_as_text(made->sdp);
  JsonBuilder *said = word(type);
  with_text(said, "sdp", text);
  say(said);
  gst_webrtc_session_description_free(made);
}

static char *login(const char *user, const char *password)
{
  g_autofree char *a = g_uri_escape_string(user ? user : "", NULL, FALSE);
  g_autofree char *b = g_uri_escape_string(password ? password : "", NULL, FALSE);
  return g_strdup_printf("%s:%s", a, b);
}
/* "turn:host:port?transport=udp" of the browsers is "turn://name:password@host:port?transport=udp" here. */
static void use_servers(void)
{
  if (!servers || !JSON_NODE_HOLDS_ARRAY(servers)) return;
  JsonArray *all = json_node_get_array(servers);
  gboolean stun = FALSE;
  for (guint i = 0; i < json_array_get_length(all); i++) {
    JsonObject *item = json_array_get_object_element(all, i);
    if (!item || !json_object_has_member(item, "urls")) continue;
    JsonArray *urls = json_object_get_array_member(item, "urls");
    for (guint n = 0; urls && n < json_array_get_length(urls); n++) {
      const char *url = json_array_get_string_element(urls, n);
      if (!url) continue;
      if (g_str_has_prefix(url, "stun:") && !stun) {
        g_autofree char *to = g_strdup_printf("stun://%s", url + 5);
        g_object_set(rtc, "stun-server", to, NULL);
        stun = TRUE;
      } else if (g_str_has_prefix(url, "turn:") || g_str_has_prefix(url, "turns:")) {
        const char *host = strchr(url, ':') + 1;
        g_autofree char *who = login(json_object_get_string_member_with_default(item, "username", ""), json_object_get_string_member_with_default(item, "credential", ""));
        g_autofree char *to = g_strdup_printf("%s://%s@%s", g_str_has_prefix(url, "turns:") ? "turns" : "turn", who, host);
        gboolean taken = FALSE;
        g_signal_emit_by_name(rtc, "add-turn-server", to, &taken);
      }
    }
  }
}

/* ---------- the net gets worse and better ---------- */

static gboolean read_loss(GQuark name, const GValue *value, gpointer into)
{
  (void)name;
  if (!GST_VALUE_HOLDS_STRUCTURE(value)) return TRUE;
  const GstStructure *row = gst_value_get_structure(value);
  double lost;
  if (gst_structure_get_double(row, "fraction-lost", &lost) && lost > *(double *)into) *(double *)into = lost;
  return TRUE;
}
static void on_stats(GstPromise *promise, gpointer nothing)
{
  (void)nothing;
  double lost = -1;
  if (gst_promise_wait(promise) == GST_PROMISE_RESULT_REPLIED && gst_promise_get_reply(promise))
    gst_structure_foreach(gst_promise_get_reply(promise), read_loss, &lost);
  gst_promise_unref(promise);
  if (lost < 0 || !pipe_) return;
  int next = lost > 0.08 ? MAX(BITRATE_LEAST, bitrate * 7 / 10) : lost < 0.02 ? MIN(BITRATE_MOST, bitrate * 108 / 100) : bitrate;
  if (next == bitrate) return;
  bitrate = next;
  g_autoptr(GstElement) pen = gst_bin_get_by_name(GST_BIN(pipe_), "pen");
  if (pen) g_object_set(pen, "target-bitrate", bitrate, NULL);
}
static gboolean measure(gpointer nothing)
{
  if (!rtc) return G_SOURCE_REMOVE;
  if (lens_pad) g_signal_emit_by_name(rtc, "get-stats", NULL, gst_promise_new_with_change_func(on_stats, nothing, NULL));
  return G_SOURCE_CONTINUE;
}

/* ---------- the own side ---------- */

static void drop_lens(void)
{
  if (lens_wait) { g_source_remove(lens_wait); lens_wait = 0; }
  asking_lens = FALSE;
  if (!lens) return;
  g_autoptr(GstElement) eye = gst_bin_get_by_name(GST_BIN(pipe_), "eye");
  g_autoptr(GstPad) dark = gst_element_get_static_pad(eye, "sink_0");
  g_object_set(eye, "active-pad", dark, NULL);
  gst_element_set_state(lens, GST_STATE_NULL);
  if (lens_pad) {
    g_autoptr(GstPad) out = gst_element_get_static_pad(lens, "src");
    if (out) gst_pad_unlink(out, lens_pad);
    gst_element_release_request_pad(eye, lens_pad);
    g_clear_pointer(&lens_pad, gst_object_unref);
  }
  gst_bin_remove(GST_BIN(pipe_), lens);
  lens = NULL;
}
static gint lens_out, eye_out, pen_in, pen_out; /* for the test only */
static GstPadProbeReturn count(GstPad *pad, GstPadProbeInfo *info, gpointer into)
{
  (void)pad; (void)info;
  g_atomic_int_inc((gint *)into);
  return GST_PAD_PROBE_OK;
}
static gboolean lens_lit(gpointer nothing)
{
  (void)nothing;
  if (!lens || !asking_lens) return G_SOURCE_REMOVE;
  asking_lens = FALSE;
  if (lens_wait) { g_source_remove(lens_wait); lens_wait = 0; }
  g_autoptr(GstElement) eye = gst_bin_get_by_name(GST_BIN(pipe_), "eye");
  g_object_set(eye, "active-pad", lens_pad, NULL);
  if (testing) {
    g_autoptr(GstPad) now = NULL;
    g_autoptr(GstCaps) caps = gst_pad_get_current_caps(lens_pad);
    g_autofree char *text = caps ? gst_caps_to_string(caps) : NULL;
    g_object_get(eye, "active-pad", &now, NULL);
    g_printerr("lens %s of %s: %s\n", GST_PAD_NAME(now), GST_PAD_NAME(lens_pad), text ? text : "no caps");
    g_autoptr(GstElement) pen = gst_bin_get_by_name(GST_BIN(pipe_), "pen");
    g_autoptr(GstPad) seen_out = gst_element_get_static_pad(eye, "src");
    gst_pad_add_probe(seen_out, GST_PAD_PROBE_TYPE_BUFFER, count, &eye_out, NULL);
    g_autoptr(GstPad) in = gst_element_get_static_pad(pen, "sink"), out = gst_element_get_static_pad(pen, "src");
    gst_pad_add_probe(in, GST_PAD_PROBE_TYPE_BUFFER, count, &pen_in, NULL);
    gst_pad_add_probe(out, GST_PAD_PROBE_TYPE_BUFFER, count, &pen_out, NULL);
    gst_pad_add_probe(lens_pad, GST_PAD_PROBE_TYPE_BUFFER, count, &lens_out, NULL);
  }
  say_camera(TRUE);
  return G_SOURCE_REMOVE;
}
static GstPadProbeReturn on_first(GstPad *pad, GstPadProbeInfo *info, gpointer nothing)
{
  (void)pad; (void)info;
  g_idle_add(lens_lit, nothing);
  return GST_PAD_PROBE_REMOVE;
}
static void lens_failed(const char *text)
{
  gboolean asked = asking_lens && !quiet;
  drop_lens();
  if (asked) say_error(text); else say_camera(FALSE);
}
static gboolean lens_late(gpointer nothing)
{
  (void)nothing;
  lens_wait = 0;
  lens_failed("Камера не ответила. Возможно, её занимает другая программа");
  return G_SOURCE_REMOVE;
}
static void light(gboolean screen)
{
  drop_lens();
  if (!pipe_) { say_error("Звонок ещё не начался"); return; }
  if (screen && !testing && (g_getenv("WAYLAND_DISPLAY") || !has("ximagesrc"))) { say_error("Показ экрана работает только в сеансе X11"); return; }
  g_autofree char *text = g_strdup_printf("%s ! videoconvert ! videoscale add-borders=true ! videorate drop-only=true max-rate=%d ! video/x-raw,format=I420,width=%d,height=%d,pixel-aspect-ratio=1/1 ! queue max-size-buffers=2 leaky=downstream",
    testing ? "videotestsrc is-live=true pattern=ball ! video/x-raw,framerate=15/1" : screen ? "ximagesrc use-damage=false ! video/x-raw,framerate=10/1" : "v4l2src ! decodebin", 24, WIDTH, HEIGHT);
  g_autoptr(GError) error = NULL;
  lens = gst_parse_bin_from_description(text, TRUE, &error);
  if (!lens) { say_error("Камера не найдена"); return; }
  gst_element_set_name(lens, "lens");
  gst_bin_add(GST_BIN(pipe_), lens);
  g_autoptr(GstElement) eye = gst_bin_get_by_name(GST_BIN(pipe_), "eye");
  lens_pad = gst_element_request_pad_simple(eye, "sink_%u");
  g_autoptr(GstPad) out = gst_element_get_static_pad(lens, "src");
  gst_pad_link(out, lens_pad);
  gst_pad_add_probe(out, GST_PAD_PROBE_TYPE_BUFFER, on_first, NULL, NULL);
  asking_lens = TRUE;
  lens_wait = g_timeout_add_seconds(8, lens_late, NULL);
  if (gst_element_sync_state_with_parent(lens) == FALSE) lens_failed("Камера не включилась");
}

static gboolean on_bus(GstBus *bus, GstMessage *message, gpointer nothing)
{
  (void)bus; (void)nothing;
  if (GST_MESSAGE_TYPE(message) == GST_MESSAGE_LATENCY) { gst_bin_recalculate_latency(GST_BIN(pipe_)); return TRUE; }
  if (GST_MESSAGE_TYPE(message) != GST_MESSAGE_ERROR) return TRUE;
  g_autoptr(GError) error = NULL;
  g_autofree char *more = NULL;
  gst_message_parse_error(message, &error, &more);
  g_printerr("%s: %s (%s)\n", GST_OBJECT_NAME(message->src), error->message, more ? more : "");
  if (lens && gst_object_has_as_ancestor(message->src, GST_OBJECT(lens))) { lens_failed("Камера недоступна"); return TRUE; }
  g_autofree char *path = gst_object_get_path_string(message->src);
  say_error(strstr(path, "micro") ? "Микрофон недоступен" : strstr(path, "speaker") ? "Звук недоступен" : "Звонок прервался");
  say_state("failed");
  return TRUE;
}

/* Inside of webrtcbin every packet waits until the speakers would play it. A call must not wait: what is ready goes out at once. */
static void on_inner(GstBin *bin, GstBin *inner, GstElement *element, gpointer nothing)
{
  (void)bin; (void)inner; (void)nothing;
  GstElementFactory *made = gst_element_get_factory(element);
  if (made && !g_strcmp0(GST_OBJECT_NAME(made), "clocksync")) g_object_set(element, "sync", FALSE, NULL);
}

static gboolean build(int opus, int vp8)
{
  gboolean clean = has("webrtcdsp") && has("webrtcechoprobe");
  const char *mic = testing ? "audiotestsrc is-live=true wave=ticks" : has("pulsesrc")
    /* Without our own echo canceller the sound server is asked for one. */
    ? "pulsesrc name=micro buffer-time=80000 latency-time=10000 client-name=\"VVVion Space\" stream-properties=\"props,media.role=phone,filter.want=echo-cancel\"" : "autoaudiosrc name=micro";
  const char *out = testing ? "fakesink sync=true" : has("pulsesink") ? "pulsesink name=speaker buffer-time=80000 latency-time=10000 client-name=\"VVVion Space\" stream-properties=\"props,media.role=phone\"" : "autoaudiosink name=speaker";
  g_autofree char *text = g_strdup_printf(
    /* The encoder counts in 90000ths: otherwise it would keep the two frames a second of the dark picture for the camera too. */
    /* What is heard goes through one mixer from the start, so the echo canceller always knows what the speakers play. */
    "audiotestsrc is-live=true wave=silence samplesperbuffer=480 ! audio/x-raw,format=S16LE,rate=48000,channels=2 ! audiomixer name=ear_mix ! audioconvert ! audioresample ! audio/x-raw,format=S16LE,rate=48000,channels=2 ! %s queue ! %s "
    "%s ! audioconvert ! audioresample ! audio/x-raw,format=S16LE,rate=48000,channels=1 ! %s volume name=mic ! queue ! opusenc audio-type=voice inband-fec=true packet-loss-percentage=8 bitrate=32000 ! "
    "rtpopuspay pt=%d ! application/x-rtp,media=audio,encoding-name=OPUS,clock-rate=48000,encoding-params=(string)2,payload=%d ! rtc.sink_0 "
    "videotestsrc is-live=true pattern=black ! video/x-raw,format=I420,width=%d,height=%d,framerate=2/1,pixel-aspect-ratio=1/1 ! eye.sink_0 "
    "input-selector name=eye sync-streams=false ! queue max-size-buffers=2 leaky=downstream ! vp8enc name=pen timebase=1/90000 deadline=1 cpu-used=8 threads=2 end-usage=cbr target-bitrate=%d keyframe-max-dist=120 ! "
    "rtpvp8pay pt=%d picture-id-mode=2 ! application/x-rtp,media=video,encoding-name=VP8,clock-rate=90000,payload=%d ! rtc.sink_1 "
    "webrtcbin name=rtc bundle-policy=max-bundle latency=80",
    clean ? "webrtcechoprobe name=ear !" : "", out, mic, clean ? "webrtcdsp probe=ear !" : "", opus, opus, WIDTH, HEIGHT, bitrate, vp8, vp8);
  g_autoptr(GError) error = NULL;
  pipe_ = gst_parse_launch(text, &error);
  if (!pipe_ || error) { g_printerr("pipeline: %s\n", error ? error->message : ""); g_clear_object(&pipe_); return FALSE; }
  rtc = gst_bin_get_by_name(GST_BIN(pipe_), "rtc");
  g_signal_connect(rtc, "deep-element-added", G_CALLBACK(on_inner), NULL);
  g_autoptr(GstIterator) inside = gst_bin_iterate_all_by_element_factory_name(GST_BIN(rtc), "clocksync");
  GValue found = G_VALUE_INIT;
  while (gst_iterator_next(inside, &found) == GST_ITERATOR_OK) { g_object_set(g_value_get_object(&found), "sync", FALSE, NULL); g_value_reset(&found); }
  g_value_unset(&found);
  use_servers();
  g_autoptr(GstBus) bus = gst_element_get_bus(pipe_);
  gst_bus_add_watch(bus, on_bus, NULL);
  g_signal_connect(rtc, "pad-added", G_CALLBACK(on_track), NULL);
  g_signal_connect(rtc, "on-ice-candidate", G_CALLBACK(on_address), NULL);
  g_signal_connect(rtc, "notify::connection-state", G_CALLBACK(on_state), NULL);
  g_autoptr(GArray) lines = NULL;
  g_signal_emit_by_name(rtc, "get-transceivers", &lines);
  /* Lost packets are asked for again only for the picture: for the voice Opus repairs them itself, and a second number for it
     would collide with the number of the picture on the common path. */
  if (lines && lines->len > 1) g_object_set(g_array_index(lines, GstWebRTCRTPTransceiver *, 1), "do-nack", TRUE, NULL);
  g_timeout_add_seconds(2, measure, NULL);
  if (gst_element_set_state(pipe_, GST_STATE_PLAYING) == GST_STATE_CHANGE_FAILURE) return FALSE;
  return TRUE;
}

/* The numbers the other side has chosen for our two codecs. */
static int payload_of(const GstSDPMessage *sdp, const char *media, const char *codec, int otherwise)
{
  for (guint i = 0; i < gst_sdp_message_medias_len(sdp); i++) {
    const GstSDPMedia *line = gst_sdp_message_get_media(sdp, i);
    if (g_strcmp0(gst_sdp_media_get_media(line), media)) continue;
    for (guint n = 0; n < gst_sdp_media_attributes_len(line); n++) {
      const GstSDPAttribute *mark = gst_sdp_media_get_attribute(line, n);
      if (g_strcmp0(mark->key, "rtpmap") || !mark->value) continue;
      const char *name = strchr(mark->value, ' ');
      if (name && !g_ascii_strncasecmp(name + 1, codec, strlen(codec)) && name[1 + strlen(codec)] == '/') return atoi(mark->value);
    }
  }
  return otherwise;
}

static void answer(GstPromise *promise, gpointer nothing)
{
  (void)nothing;
  gst_promise_unref(promise);
  g_signal_emit_by_name(rtc, "create-answer", NULL, gst_promise_new_with_change_func(on_described, (gpointer)"answer", NULL));
}
static void take_remote(const char *type, const char *text)
{
  gboolean offer = g_strcmp0(type, "offer") == 0;
  GstSDPMessage *sdp = NULL;
  if (gst_sdp_message_new_from_text(text, &sdp) != GST_SDP_OK) { say_error("Описание звонка не читается"); return; }
  if (offer && !pipe_ && !build(payload_of(sdp, "audio", "opus", 111), payload_of(sdp, "video", "VP8", VP8))) {
    gst_sdp_message_free(sdp);
    say_error("Звук недоступен");
    return;
  }
  if (!rtc) { gst_sdp_message_free(sdp); return; }
  GstWebRTCSessionDescription *said = gst_webrtc_session_description_new(offer ? GST_WEBRTC_SDP_TYPE_OFFER : GST_WEBRTC_SDP_TYPE_ANSWER, sdp);
  GstPromise *done = offer ? gst_promise_new_with_change_func(answer, NULL, NULL) : gst_promise_new();
  g_signal_emit_by_name(rtc, "set-remote-description", said, done);
  if (!offer) { gst_promise_interrupt(done); gst_promise_unref(done); }
  gst_webrtc_session_description_free(said);
  described = TRUE;
  Address *item;
  while ((item = g_queue_pop_head(&early))) {
    g_signal_emit_by_name(rtc, "add-ice-candidate", item->index, item->text);
    g_free(item->text);
    g_free(item);
  }
}

/* ---------- words from the page ---------- */

static void obey(const char *line)
{
  g_autoptr(JsonParser) parser = json_parser_new();
  if (!json_parser_load_from_data(parser, line, -1, NULL)) return;
  JsonNode *root = json_parser_get_root(parser);
  if (!root || !JSON_NODE_HOLDS_OBJECT(root)) return;
  JsonObject *op = json_node_get_object(root);
  const char *name = json_object_get_string_member_with_default(op, "op", "");
  gboolean on = json_object_get_boolean_member_with_default(op, "on", FALSE);
  if (!g_strcmp0(name, "open")) {
    const char *needed[] = { "webrtcbin", "nicesrc", "dtlsenc", "srtpenc", "opusenc", "opusdec", "vp8enc", "vp8dec", "rtpopuspay", "audiomixer" };
    for (guint i = 0; i < G_N_ELEMENTS(needed); i++) if (!has(needed[i])) {
      g_printerr("missing: %s\n", needed[i]);
      say_error("Не хватает компонентов GStreamer. Установите gstreamer1.0-nice и gstreamer1.0-plugins-bad");
      return;
    }
    say(word("ready"));
    /* The camera joins as soon as there is a connection to join. */
    if (json_object_get_boolean_member_with_default(op, "video", FALSE)) asking_lens = TRUE;
  } else if (!g_strcmp0(name, "servers")) {
    g_clear_pointer(&servers, json_node_unref);
    if (json_object_has_member(op, "ice")) servers = json_node_copy(json_object_get_member(op, "ice"));
  } else if (!g_strcmp0(name, "offer")) {
    /* GStreamer cannot restart an old connection in another network: the page hears about it and ends the call honestly. */
    if (rtc) return;
    gboolean camera = asking_lens;
    if (!build(111, VP8)) { say_error("Звук недоступен"); return; }
    if (camera) { quiet = TRUE; light(FALSE); }
    g_signal_emit_by_name(rtc, "create-offer", NULL, gst_promise_new_with_change_func(on_described, (gpointer)"offer", NULL));
  } else if (!g_strcmp0(name, "remote")) {
    gboolean camera = asking_lens && !pipe_;
    const char *sdp = json_object_get_string_member_with_default(op, "sdp", "");
    take_remote(json_object_get_string_member_with_default(op, "type", ""), sdp);
    if (camera && pipe_) { quiet = TRUE; light(FALSE); }
  } else if (!g_strcmp0(name, "ice")) {
    const char *candidate = json_object_get_string_member_with_default(op, "candidate", "");
    int index = (int)json_object_get_int_member_with_default(op, "index", 0);
    if (!*candidate) return;
    if (rtc && described) { g_signal_emit_by_name(rtc, "add-ice-candidate", index, candidate); return; }
    Address *item = g_new0(Address, 1);
    item->index = index;
    item->text = g_strdup(candidate);
    g_queue_push_tail(&early, item);
  } else if (!g_strcmp0(name, "microphone")) {
    g_autoptr(GstElement) mic = pipe_ ? gst_bin_get_by_name(GST_BIN(pipe_), "mic") : NULL;
    if (mic) g_object_set(mic, "mute", !on, NULL);
  } else if (!g_strcmp0(name, "camera") || !g_strcmp0(name, "screen")) {
    quiet = FALSE;
    if (on) light(!g_strcmp0(name, "screen")); else { drop_lens(); say_camera(FALSE); }
  } else if (!g_strcmp0(name, "close")) g_main_loop_quit(loop);
}
static gboolean on_input(GIOChannel *from, GIOCondition condition, gpointer nothing)
{
  (void)nothing;
  g_autofree char *line = NULL;
  gsize length = 0;
  if (condition & G_IO_IN && g_io_channel_read_line(from, &line, &length, NULL, NULL) == G_IO_STATUS_NORMAL) { obey(line); return G_SOURCE_CONTINUE; }
  g_main_loop_quit(loop);
  return G_SOURCE_REMOVE;
}

int main(int argc, char **argv)
{
  testing = g_getenv("VVVION_CALL_TEST") != NULL;
  has_screen = gtk_init_check(&argc, &argv);
  gst_init(&argc, &argv);
  loop = g_main_loop_new(NULL, FALSE);
  GIOChannel *input = g_io_channel_unix_new(0);
  g_io_channel_set_encoding(input, "UTF-8", NULL);
  g_io_add_watch(input, G_IO_IN | G_IO_HUP | G_IO_ERR, on_input, NULL);
  g_main_loop_run(loop);
  if (pipe_) gst_element_set_state(pipe_, GST_STATE_NULL);
  if (testing) g_printerr("lens %d, selector %d, encoder %d -> %d\n", lens_out, eye_out, pen_in, pen_out);
  if (testing) g_printerr("HEARD %d SEEN %d\n", g_atomic_int_get(&heard), g_atomic_int_get(&seen));
  return 0;
}
