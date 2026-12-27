using System.Text.RegularExpressions;

namespace Catalog.Contracts;

public sealed record SourceProof(string Source, string Url, long SourceVersion, long FieldVersion,
    string License, string Digest, DateTimeOffset ObservedAt, DateTimeOffset ExpiresAt);

public sealed record Sample(decimal Hz, decimal Value);

public sealed record Measurement(string Method, string MethodVersion, string Rig, string Calibration,
    string Software, string Fit, string Channel, string Baseline, decimal? Uncertainty, Sample[] Points)
{
    public bool Valid(string kind)
    {
        if (Points is not { Length: >= 2 and <= 4096 } || Uncertainty is < 0 or > 10000 ||
            Channel is not ("left" or "right" or "mean") ||
            !new[] { Method, MethodVersion, Rig, Calibration, Software, Fit, Baseline }.All(FieldValue.Text))
            return false;
        decimal last = 0;
        foreach (var point in Points)
        {
            if (point == null || point.Hz <= last || point.Hz > 200000 ||
                point.Value is < -300 or > 300 || kind == "distortion" && point.Value < 0) return false;
            last = point.Hz;
        }
        return true;
    }

    public string? Difference(Measurement other)
    {
        if (Method != other.Method || MethodVersion != other.MethodVersion) return "method";
        if (Rig != other.Rig) return "rig";
        if (Calibration != other.Calibration) return "calibration";
        if (Software != other.Software) return "software";
        if (Fit != other.Fit) return "fit";
        if (Channel != other.Channel) return "channel";
        return Baseline != other.Baseline ? "baseline" : null;
    }
}

public sealed record FieldValue(string Revision, string Kind, string Unit, decimal? Number = null,
    string? Label = null, Measurement? Curve = null)
{
    internal static bool Text(string? value) => value is { Length: > 0 and <= 96 } &&
        value.Trim() == value && !value.Any(char.IsControl);

    public bool Valid() => Text(Revision) && (Kind switch
    {
        "weight" => Scalar("g", 5000),
        "impedance" => Scalar("ohm", 100000),
        "sensitivity" => Unit is "dB" or "dB/V" or "dB/mW" && Scalar(Unit, 300),
        "driver-size" => Scalar("mm", 200),
        "cable" => Scalar("m", 100),
        "battery" => Scalar("h", 1000),
        "frequency-range" => Word("Hz", @"^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?-[1-9][0-9]{3,5}\z"),
        "bluetooth" => Word("version", @"^[1-9]\.[0-9]\z"),
        "enclosure" => Tag() && Label is "open" or "closed" or "semi-open",
        "driver" => Tag() && Label is "planar" or "dynamic" or "armature" or "electrostatic" or "hybrid",
        "frequency-response" or "isolation" => Series("dB"),
        "distortion" => Series("%"),
        "device-plug" or "headphone-plug" or "wireless" or "codecs" => Connection(),
        _ => false
    });

    private bool Connection()
    {
        if (!Tag() || Label is not { Length: > 0 and <= 96 } ||
            Revision.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('.' or '-' or '_'))) return false;
        var parts = Label.Split('+');
        if (parts.Length > 6) return false;
        for (int i = 0; i < parts.Length; i++)
        {
            if (i > 0 && string.CompareOrdinal(parts[i - 1], parts[i]) >= 0) return false;
            if (!(Kind switch
            {
                "device-plug" => parts[i] is "2.5mm" or "3.5mm" or "4.4mm" or "6.35mm" or "lightning" or "usb-a" or "usb-c" or "walkman-5pole" or "xlr-4",
                "headphone-plug" => parts[i] is "2.5mm" or "2.5mm-lock" or "2pin-0.78mm" or "2pin-0.78mm-recessed" or "3.5mm" or "3.5mm-trrs" or "a2dc" or "ath-im-2pin" or "dual-2.5mm" or "dual-2.5mm-lock" or "dual-3.5mm" or "dual-3.5mm-lock" or "dual-3.5mm-trs" or "dual-3.5mm-ts" or "dual-a2dc" or "dual-mini-xlr-4" or "dual-sennheiser-2pin" or "fixed" or "lemo" or "mini-xlr" or "mini-xlr-3" or "mmcx" or "odu" or "sennheiser-ie-pro" or "sennheiser-ie40-pro" or "sony-ex-screw" or "usb-c",
                "wireless" => parts[i] is "bluetooth" or "infrared" or "radio",
                "codecs" => parts[i] is "aac" or "aptx" or "aptx-adaptive" or "aptx-hd" or "aptx-ll" or "lc3" or "ldac" or "sbc",
                _ => false
            })) return false;
        }
        return true;
    }

    private bool Scalar(string unit, decimal max) => Label == null && Curve == null &&
        Unit == unit && Number > 0 && Number <= max;
    private bool Word(string unit, string form) => Number == null && Curve == null && Unit == unit && Label != null && Regex.IsMatch(Label, form);
    private bool Tag() => Unit == "category" && Number == null && Curve == null;
    private bool Series(string unit) => Unit == unit && Number == null && Label == null && Curve?.Valid(Kind) == true;
}

public sealed record VerifiedField(Variant Variant, FieldValue Value, SourceProof[] Proofs, bool Searchable = false);
public sealed record FieldEvent(Variant Variant, long HardwareVersion, FieldValue Value, string Source,
    long SourceVersion, long FieldVersion, long Sequence, string Url, string Digest, DateTimeOffset ObservedAt);
public sealed record OpinionEvent(Variant Variant, long HardwareVersion, string Source, string Category,
    long SourceVersion, long FieldVersion, string Digest, string Url, string Topic, string Setting,
    string Position, DateTimeOffset ObservedAt, DateOnly? Posted = null);
public sealed record DeviceSetup(string Platform, string OsVersion, string Device, string Firmware,
    string Region, string App, string AppVersion, string Transport, string Setting);
public sealed record CompatibilityEvent(Variant Variant, long HardwareVersion, string Source,
    long SourceVersion, long FieldVersion, long Sequence, string Digest, string Url, DateTimeOffset ObservedAt,
    string Feature, DeviceSetup Setup, bool Supported);
public sealed record DeviceFinding(string Feature, DeviceSetup Setup, bool Supported, SourceProof[] Proofs);
public sealed record DeviceSupport(string VariantId, string Revision, bool Truncated, DeviceFinding[] Results);
public sealed record ComparisonLimit(string VariantId, string Reason);
public sealed record PublishedField(FieldValue Value, SourceProof[] Proofs, ComparisonLimit[] IncompatibleWith);
