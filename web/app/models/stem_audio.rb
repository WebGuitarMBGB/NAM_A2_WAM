# The audio file of a separated stem, checked against the separation's
# manifest before it is stored (docs/STUDIO_SEPARATION_VALIDATION.md):
#   wav   Float32 stereo 44.1 kHz WAV of exactly `frames` (lossless, the
#         browser's fallback);
#   opus  Ogg Opus stereo (StemOpus.js, 192 kbit/s): one logical stream,
#         OpusHead then OpusTags, ended by an end-of-stream page whose granule
#         is pre-skip + frames at 48 kHz, so a truncated file is refused.
# Page CRCs are left to the decoders.
module StemAudio
  OPUS_RATE = 48_000
  WAV_FORMAT = [ 3, 2, 44_100, 352_800, 8, 32 ].freeze
  CONTENT_TYPES = { "wav" => "audio/wav", "opus" => "audio/ogg" }.freeze
  EXTENSIONS = { "wav" => "wav", "opus" => "ogg" }.freeze

  module_function

  def wav_bytes(frames) = 44 + frames * 8

  # 48 kHz samples of a 44.1 kHz source, rounded like Math.round in StemOpus.js.
  def opus_samples(frames, sample_rate = 44_100) = (frames * OPUS_RATE + sample_rate / 2) / sample_rate

  # "wav" or "opus" when the file holds exactly `frames` of stereo audio, else nil.
  def format(io, frames:)
    io.rewind
    magic = io.read(4)
    io.rewind
    case magic
    when "RIFF" then "wav" if valid_wav?(io, frames)
    when "OggS" then "opus" if valid_opus?(io, frames)
    end
  ensure
    io.rewind
  end

  # A stored stem matches its manifest (checked again before publication).
  def stored?(attachment, frames)
    return false unless attachment.attached?

    attachment.content_type == CONTENT_TYPES["opus"] || attachment.byte_size == wav_bytes(frames)
  end

  def valid_wav?(io, frames)
    expected = wav_bytes(frames)
    header = io.read(44)
    header&.bytesize == 44 && header[8, 8] == "WAVEfmt " && header[36, 4] == "data" &&
      header[4, 4].unpack1("V") == expected - 8 && header[16, 4].unpack1("V") == 16 &&
      header[20, 16].unpack("vvVVvv") == WAV_FORMAT && header[40, 4].unpack1("V") == frames * 8 &&
      io.size == expected
  end

  # Walks the pages without reading the audio packets.
  def valid_opus?(io, frames)
    serial = nil
    pre_skip = nil
    granule = 0
    sequence = 0
    ended = false
    until io.eof?
      return false if ended # nothing may follow the end-of-stream page

      header = io.read(27)
      return false unless header&.bytesize == 27 && header[0, 4] == "OggS" && header.getbyte(4).zero?

      flags = header.getbyte(5)
      page_granule = header[6, 8].unpack1("q<")
      page_serial, page_sequence = header[14, 8].unpack("VV")
      lacing = io.read(header.getbyte(26))&.bytes
      return false unless lacing&.size == header.getbyte(26)

      size = lacing.sum
      serial ||= page_serial
      return false unless page_serial == serial && page_sequence == sequence
      return false if flags & 1 != 0 && sequence < 2 # header packets start their own pages
      return false unless (flags & 2 != 0) == sequence.zero?

      if sequence < 2
        body = io.read(size)
        return false unless body&.bytesize == size && lacing.last.to_i < 255 # one complete packet
        if sequence.zero?
          return false unless size >= 19 && body[0, 8] == "OpusHead" && body.getbyte(8) == 1 && body.getbyte(9) == 2
          pre_skip = body[10, 2].unpack1("v")
        else
          return false unless body.start_with?("OpusTags")
        end
        return false unless page_granule.zero?
      else
        return false if size.zero? || io.size - io.pos < size
        io.seek(size, IO::SEEK_CUR)
        return false if page_granule < granule
        granule = page_granule
      end
      ended = flags & 4 != 0
      sequence += 1
    end
    ended && sequence > 2 && granule == pre_skip + opus_samples(frames)
  end
end
