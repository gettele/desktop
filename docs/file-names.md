# file name template

settings → tele → chats → files → file name template. a template names the files telegram saves to the download folder. empty (the default) keeps telegram's own names.

it works like the [title template](title-template.md): `{variable}`, `{variable|modifiers}`, `[ … ]` for optional parts, doubled brackets for literal ones, qt formats in `{date:…}` and `{time:…}`. the same modifiers apply (`lower`, `upper`, `title`, `cap`, `short`, `first`, `last`, `max:N`, `pad:N`, `k`, `default:text`).

- `{name}`: the original file name without its extension. media without a name get telegram's generated base, like `photo_2026-12-11_10-06-08`
- `{ext}`: the extension without the dot
- `{date}`, `{time}`: when the message was sent, `yyyy-MM-dd` and `HH-mm-ss` by default, any qt format like `{date:yyyy-MM}` or `{time:HH-mm}`
- `{chat}`: the chat title
- `{sender}`: the sender's name
- `{id}`: the message id
- `{type}`: `photo`, `video`, `file`, `audio`, `voice`, `round`, `gif` or `sticker`
- `{size}`: the file size in bytes

a `/` makes a subfolder of the download folder (or of a chat's own download folder), `{chat}/{name}` sorts files into a folder per chat. `..` and absolute paths are refused, and the file then gets telegram's name. characters a file name can't hold are replaced with `_` in values, and every part of the path is trimmed. if the result has no extension, the original one is added.

`{date}` and `{time}` of a file that isn't tied to a message (some automatic downloads, mini apps) fall back to the current time, and `{chat}`, `{sender}` and `{id}` are empty, so wrap them in `[ … ]`. files without a message at all keep telegram's names.

the template applies to saving documents and photos from chats, the media viewer, automatic downloads and the save as dialog's suggested name. the " (1)" suffix for names already taken still works.
