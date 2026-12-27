// Isolated test host for Microsoft Java Debug Core. Only the synthetic
// Price.java class is mapped. No extension loading or evaluation services.
import com.microsoft.java.debug.core.JavaBreakpointLocation;
import com.microsoft.java.debug.core.adapter.*;
import com.microsoft.java.debug.core.protocol.Types.SourceBreakpoint;
import com.sun.jdi.Bootstrap;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import javax.tools.ToolProvider;

public class JavaAdapterFixture {
    public static void main(String[] args) {
        var source = Path.of("Price.java").toAbsolutePath();
        if (ToolProvider.getSystemJavaCompiler().run(null, null, System.err, "-g", source.toString()) != 0) {
            throw new IllegalStateException("Cannot compile price fixture");
        }
        var context = new ProviderContext();
        context.registerProvider(IVirtualMachineManagerProvider.class,
            (IVirtualMachineManagerProvider) Bootstrap::virtualMachineManager);
        for (var provider : List.of(ISourceLookUpProvider.class, IHotCodeReplaceProvider.class,
                IEvaluationProvider.class, ICompletionsProvider.class)) {
            var impl = (IProvider) Proxy.newProxyInstance(JavaAdapterFixture.class.getClassLoader(),
                new Class<?>[] { provider }, (proxy, method, parameters) -> switch (method.getName()) {
                    case "initialize", "clearState", "close", "onClassRedefined" -> null;
                    case "isInEvaluation", "supportsRealtimeBreakpointVerification" -> false;
                    case "getEventHub" -> io.reactivex.Observable.empty();
                    case "getSource" -> "Price".equals(parameters[0])
                        ? new Source(source.toUri().toString(), SourceType.LOCAL) : null;
                    case "getBreakpointLocations" -> Arrays.stream((SourceBreakpoint[])parameters[1])
                        .map(point -> {
                            var site = new JavaBreakpointLocation(point.line, point.column);
                            site.setClassName("Price");
                            return site;
                        }).toArray(JavaBreakpointLocation[]::new);
                    case "getJavaRuntimeVersion", "getOriginalLineMappings", "getDecompiledLineMappings" -> null;
                    default -> throw new UnsupportedOperationException(method.getName());
                });
            context.registerProvider(provider, impl);
        }
        var server = new ProtocolServer(System.in, System.out, context);
        System.err.println("Ready for DAP");
        server.run();
    }
}
