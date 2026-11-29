using System.Net.Http;
using System.Net.Sockets;
using System.Security.Authentication;
using BiliIndexTranslate.Core.Localization;

namespace BiliIndexTranslate.Core.Translation;

/// <summary>
/// Turns a failed connection into an error that says what was aimed at: the proxy the system routes the
/// request through, the relay, or the endpoint. The address (host and port only, never credentials, path or
/// query) is only in <see cref="TranslationError.TextArgs"/>, i.e. in the text the user sees; the English
/// <see cref="TranslationError.Message"/> that reaches the log and diagnostic bundle names the target type only.
/// </summary>
public static class NetworkFailure
{
    /// <param name="requestUri">The URL that was actually requested (the relay's, when the relay is on).</param>
    public static TranslationError Describe(Exception ex, Uri requestUri, RequestRoute route, ITranslationTransport transport)
    {
        // A response with a status is not a connection problem: no target.
        if (ex is HttpRequestException { StatusCode: { } sc })
            return ErrorText.Create(TranslationErrorKind.Network, "Err_NetHttpStatus", route, null, (int)sc);

        var proxy = ProxyOf(transport, requestUri);
        var target = proxy is not null ? NetworkTarget.Proxy : route == RequestRoute.Relay ? NetworkTarget.Relay : NetworkTarget.Endpoint;
        var address = (proxy ?? requestUri).Authority;
        var targetEnglish = ErrorText.TargetName(InterfaceLanguage.English, target);

        var (key, args, what) = Find<SocketException>(ex) is { } se
            ? se.SocketErrorCode switch
            {
                SocketError.ConnectionRefused => ("Err_NetRefused", new object?[] { target, address }, $"Connection failed (ConnectionRefused) at the {targetEnglish}."),
                SocketError.HostNotFound or SocketError.NoData => ("Err_NetHostNotFound", new object?[] { target, address }, $"Connection failed ({se.SocketErrorCode}) at the {targetEnglish}."),
                var code => ("Err_NetSocket", new object?[] { code.ToString(), target, address }, $"Connection failed ({code}) at the {targetEnglish}."),
            }
            : Find<AuthenticationException>(ex) is not null
                ? ("Err_NetTls", new object?[] { target, address }, $"TLS handshake failed at the {targetEnglish}.")
                : ("Err_NetFailed", new object?[] { target, address }, $"Connection failed at the {targetEnglish}.");

        return new TranslationError(TranslationErrorKind.Network, what, route)
        {
            TextKey = key,
            TextArgs = args,
            Target = target,
        };
    }

    private static Uri? ProxyOf(ITranslationTransport transport, Uri requestUri)
    {
        try { return transport.ProxyFor(requestUri); }
        catch (Exception) { return null; }
    }

    private static T? Find<T>(Exception ex) where T : Exception
    {
        for (var e = ex; e is not null; e = e.InnerException!)
        {
            if (e is T t) return t;
            if (e.InnerException is null) break;
        }
        return null;
    }
}
