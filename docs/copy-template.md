# copied messages template

settings → tele → messages → copying → copied messages. a template sets the text you get when you select two or more messages and copy them with ctrl+c or "copy selected text". empty (the default) keeps telegram's own format.

a single selected message is still copied as just its text, but an album selected on its own uses the template. text selected inside a message, dragging messages out of the window, translating a selection and copying as markdown or html don't use the template.

it works like the [title template](title-template.md): `{variable}`, `{variable|modifiers}`, `[ … ]` for optional parts, doubled brackets for literal ones, qt formats in `{date:…}`, `{time:…}` and `{edited:…}`. the field takes several lines: enter starts a new one, ctrl+enter saves.

- `{text}`: the message the way telegram copies it, with its media label and formatting. an album is one message
- `{media}`: the type in brackets, in telegram's own words: `[Photo]`, `[GIF]`, `[Audio file]`, `[2 photos]` for an album. empty for text messages
- `{details}`: artist and title of a track, name and size of a file, length of a voice message or a video, emoji of a sticker. empty for everything else
- `{caption}`: the text without the media label. polls, contacts, locations and other messages without a label go here whole
- `{date}`, `{time}`: when the message was sent, in the system's short format by default, or any qt format like `{date:dd/MM/yyyy}` and `{time:HH:mm:ss}`, with month and day names in the system's language
- `{edited}`: telegram's "edited" word for edited messages, `{edited:HH:mm}` is the time of the edit
- `{id}`, `{link}`: the message id and its link. only messages in channels and supergroups have a link
- `{n}`: the number of the message in the copied text, from 1
- `{sender}`, `{username}`: who sent it, `{sender|short}` is the first name
- `{forwarded}`: who a forwarded message is from
- `{reply}`, `{quote}`: who the message replies to, and the quoted text
- `{chat}`, `{topic}`: the chat's name and the topic's name

the usual modifiers apply (`lower`, `upper`, `title`, `cap`, `short`, `first`, `last`, `max:N`, `pad:N`, `k`, `default:text`). `{text}` and `{caption}` keep their formatting, so they take only `lower`, `upper`, `title`, `cap` and `default`, the others do nothing there. links always stay as they are.

messages are joined with one line break. end the template with a line break to get an empty line between them. line breaks after the last message are removed. when you copy from several topics, telegram's topic lines stay unless the template has `{topic}`.

presets has three: telegram (empty), detailed and short. detailed is

```
[[{date:dd/MM/yyyy} {time:HH:mm:ss}]] {sender}:[
{media|lower}][ {details}][
{caption}]

```

and copies messages like this:

```
[28/12/2026 18:30:05] Alice:
Dinner at seven?

[28/12/2026 18:30:41] Alice:
[photo]
The view from here

[28/12/2026 18:31:12] Bob:
[audio file] Artist – Song title
```
